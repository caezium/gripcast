import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "gripcast-container-"));
const envPath = join(directory, "test.env");
const project = `gripcast-test-${crypto.randomUUID().slice(0, 8)}`;
const webhookSecret = "synthetic-container-test-secret";
const messageId = `container-test-${crypto.randomUUID()}`;

await writeFile(envPath, [
  "PHOTON_PROJECT_ID=00000000-0000-4000-8000-000000000001",
  "PHOTON_PROJECT_SECRET=synthetic-container-test-credential",
  `SPECTRUM_WEBHOOK_SECRET=${webhookSecret}`,
  "GRIPCAST_WEBSITE_URL=https://gripcast.test",
  "GRIPCAST_ALLOWED_ORIGINS=https://gripcast.test",
  // Deliberately use local defaults: Compose must override both values.
  "HOST=127.0.0.1",
  "GRIPCAST_DATABASE=./data/local.sqlite",
].join("\n") + "\n", { mode: 0o600 });

const environment = { ...process.env, GRIPCAST_ENV_FILE: envPath, GRIPCAST_PORT: "0" };
const compose = ["docker", "compose", "--env-file", envPath, "-f", join(root, "compose.yaml"), "-p", project];
async function run(command: string[]): Promise<string> {
  const process = Bun.spawn(command, { cwd: root, env: environment, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited,
  ]);
  if (code !== 0) throw new Error(`${command[0]} ${command[1]} failed (${code}):\n${stderr}\n${stdout}`);
  return stdout.trim();
}
const inspectDatabase = `
  import { Database } from "bun:sqlite";
  import { statSync } from "node:fs";
  const path = process.env.GRIPCAST_DATABASE;
  const db = new Database(path, { readonly: true });
  const row = db.query("SELECT COUNT(*) AS count FROM inbox WHERE id=?").get(process.argv[1]);
  const jobs = db.query("SELECT COUNT(*) AS count FROM outbox").get();
  let readOnly = false;
  try { await Bun.write("/app/container-write-probe", "probe"); }
  catch (error) { readOnly = error.code === "EROFS"; }
  await Bun.write("/tmp/gripcast-probe", "probe");
  console.log(JSON.stringify({
    uid: process.getuid(), path, count: row.count, jobs: jobs.count, readOnly,
    mode: statSync(path).mode & 0o777,
    bakedCredentials: await Bun.file("/app/imessage/.env").exists() || await Bun.file("/app/.env").exists()
  }));
  db.close();
`;
async function database() {
  return JSON.parse(await run([...compose, "exec", "-T", "imessage", "bun", "-e", inspectDatabase, messageId]));
}
async function endpoint() {
  const port = await run([...compose, "port", "imessage", "3000"]);
  assert.match(port, /^127\.0\.0\.1:\d+$/);
  return `http://${port}`;
}

try {
  await run([...compose, "config", "--quiet"]);
  if (!process.argv.includes("--skip-build")) {
    console.log("Building the iMessage image…");
    await run([...compose, "build"]);
  }
  console.log("Starting an isolated container with synthetic credentials…");
  await run([...compose, "up", "-d", "--no-build", "--wait", "--wait-timeout", "45"]);
  const firstId = await run([...compose, "ps", "-q", "imessage"]);
  const url = await endpoint();
  assert.equal((await fetch(url + "/health")).status, 200);
  assert.equal((await fetch(url + "/api/imessage/account")).status, 401);

  // An unknown synthetic sender is recorded but cannot enqueue an outbound text.
  const body = JSON.stringify({ event: "messages", message: {
    id: messageId, platform: "iMessage", direction: "inbound",
    space: { id: "synthetic-space", platform: "iMessage", type: "dm" },
    sender: { id: "+15555550101" }, content: { type: "text", text: "CONDITIONS" },
  } });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "v0=" + createHmac("sha256", webhookSecret).update(`v0:${timestamp}:${body}`).digest("hex");
  const post = (signature: string) => fetch(url + "/api/imessage/webhook", {
    method: "POST", body, headers: { "Content-Type": "application/json", "X-Spectrum-Timestamp": timestamp, "X-Spectrum-Signature": signature },
  });
  assert.equal((await post("v0=invalid")).status, 401);
  assert.equal((await post(signature)).status, 200);
  assert.equal((await post(signature)).status, 200);
  const before = await database();
  assert.notEqual(before.uid, 0);
  assert.equal(before.path, "/data/gripcast.sqlite");
  assert.equal(before.count, 1);
  assert.equal(before.jobs, 0);
  assert.equal(before.mode, 0o600);
  assert.equal(before.readOnly, true);
  assert.equal(before.bakedCredentials, false);
  const platform = await run([...compose, "exec", "-T", "imessage", "bun", "-e", "console.log(process.platform + '/' + process.arch)"]);
  const expected = process.env.DOCKER_DEFAULT_PLATFORM?.replace("amd64", "x64");
  if (expected) assert.equal(platform, expected);

  console.log("Replacing the container and checking its persistent database…");
  await run([...compose, "up", "-d", "--no-build", "--force-recreate", "--wait", "--wait-timeout", "45"]);
  const secondId = await run([...compose, "ps", "-q", "imessage"]);
  assert.notEqual(secondId, firstId);
  assert.equal((await database()).count, 1);
  assert.equal((await fetch(await endpoint() + "/health")).status, 200);
  await run([...compose, "stop", "--timeout", "10"]);
  assert.equal(await run(["docker", "inspect", secondId, "--format", "{{.State.ExitCode}}"]), "0");
  console.log(`Container checks passed (${platform}): health, authorization, webhook deduplication, non-root permissions, persistence, and graceful shutdown. No messages sent.`);
} finally {
  try { await run([...compose, "down", "--volumes", "--remove-orphans"]); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
