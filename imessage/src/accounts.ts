import { Database, type SQLQueryBindings } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import type { MessagePreferences, MessageAccount, MessageTrack, PendingSignup } from "../../src/lib/messaging";

export class PublicError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const DAY = 86400000;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PublicError(400, "Invalid settings.");
  return Object.fromEntries(Object.entries(value));
};
export function phoneNumber(value: unknown): string {
  if (typeof value !== "string") throw new PublicError(400, "Enter your iMessage phone number, including country code.");
  const phone = value.replace(/[ ()-]/g, "");
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new PublicError(400, "Use a phone number with a country code, such as +44…");
  return phone;
}
export function preferences(value: unknown): MessagePreferences {
  const input = record(value), track = record(input.track), mornings = record(input.mornings);
  if (typeof track.name !== "string" || !track.name.trim() || track.name.length > 120 || /[\x00-\x1f]/.test(track.name)
    || typeof track.lat !== "number" || !Number.isFinite(track.lat) || Math.abs(track.lat) > 90
    || typeof track.lon !== "number" || !Number.isFinite(track.lon) || Math.abs(track.lon) > 180) throw new PublicError(400, "Choose a valid track.");
  if (typeof mornings.enabled !== "boolean" || typeof mornings.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(mornings.time)
    || !Array.isArray(mornings.weekdays) || mornings.weekdays.length > 7
    || !mornings.weekdays.every(d => Number.isInteger(d) && d >= 0 && d <= 6)
    || (mornings.enabled && !mornings.weekdays.length)) throw new PublicError(400, "Choose a time and at least one day for morning texts.");
  return { track: { name: track.name.trim(), lat: track.lat, lon: track.lon, timezone: "" },
    mornings: { enabled: mornings.enabled, time: mornings.time, weekdays: [...new Set<number>(mornings.weekdays)] } };
}

export interface MessagingProvider {
  register(phone: string): Promise<{ id: string; assignedNumber: string; created?: boolean }>;
  prepare(phone: string): Promise<(body: string) => Promise<string>>;
  remove(id: string): Promise<void>;
}
interface AccountRow { phone: string; provider_id: string; assigned_number: string; preferences: string; paused: number; updated_at: number; revision: number; deleting: number; }
interface SignupRow { id: string; token_hash: string; code_hash: string; phone: string; preferences: string; provider_id: string; assigned_number: string; expires_at: number; activated: number; }
interface Job { id: string; phone: string; kind: "reply" | "morning" | "control"; body: string | null; attempts: number; created_at: number; }
export interface Inbound { id: string; sender: string; text: string; }
export interface AccountDependencies {
  provider: MessagingProvider;
  timezone(track: MessageTrack): Promise<string>;
  digest(track: MessageTrack): Promise<string>;
  now?: () => number;
  website: string;
  ownerPhone?: string;
}

export class Accounts {
  private now: () => number;
  private registrationQueue: Promise<unknown> = Promise.resolve();
  constructor(readonly db: Database, private deps: AccountDependencies) {
    this.now = deps.now || Date.now;
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS accounts (phone TEXT PRIMARY KEY, provider_id TEXT NOT NULL, assigned_number TEXT NOT NULL, preferences TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, deleting INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS signups (id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, code_hash TEXT UNIQUE NOT NULL, phone TEXT NOT NULL, preferences TEXT NOT NULL, provider_id TEXT NOT NULL, assigned_number TEXT NOT NULL, expires_at INTEGER NOT NULL, activated INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS signups_phone ON signups(phone);
      CREATE TABLE IF NOT EXISTS registrations (phone TEXT PRIMARY KEY, provider_id TEXT NOT NULL, owned INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, phone TEXT NOT NULL REFERENCES accounts(phone) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, phone TEXT NOT NULL REFERENCES accounts(phone) ON DELETE CASCADE, kind TEXT NOT NULL, body TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created_at INTEGER NOT NULL, provider_message_id TEXT);
      CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(status,next_at);
      CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
    // A crash after dispatch may have sent the message. Never replay it blindly.
    this.run("UPDATE outbox SET status='uncertain' WHERE status='sending'");
    this.run("UPDATE outbox SET status='pending' WHERE status='building'");
  }
  private get<T>(sql: string, ...values: SQLQueryBindings[]) { return this.db.query<T, SQLQueryBindings[]>(sql).get(...values); }
  private all<T>(sql: string, ...values: SQLQueryBindings[]) { return this.db.query<T, SQLQueryBindings[]>(sql).all(...values); }
  private run(sql: string, ...values: SQLQueryBindings[]) { return this.db.query(sql).run(...values); }
  private registrationLock<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.registrationQueue.then(fn);
    this.registrationQueue = result.catch(() => {});
    return result;
  }
  limit(key: string, maximum: number, period: number) {
    const now = this.now();
    const row = this.get<{ count: number }>(`INSERT INTO limits(key,count,expires_at) VALUES (?,1,?)
      ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END,
      expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING count`, hash(key), now + period, now, now)!;
    if (row.count > maximum) throw new PublicError(429, "Too many requests. Please try again later.");
  }
  async signup(input: unknown, client: string): Promise<PendingSignup> {
    this.limit(`signup-ip:${client}`, 5, 3600000);
    this.limit("signup-global", 100, DAY);
    const value = record(input), phone = phoneNumber(value.phone);
    if (this.deps.ownerPhone && phone !== this.deps.ownerPhone) throw new PublicError(403, "This GripCast instance is private.");
    const prefs = preferences(value.preferences);
    this.limit(`signup-phone:${phone}`, 5, DAY);
    prefs.track.timezone = await this.deps.timezone(prefs.track);
    new Intl.DateTimeFormat("en", { timeZone: prefs.track.timezone }).format();
    return this.registrationLock(async () => {
      const registered = await this.deps.provider.register(phone);
      const id = crypto.randomUUID(), secret = token(), code = randomBytes(8).toString("hex").toUpperCase();
      const expiresAt = this.now() + 15 * 60000;
      this.db.transaction(() => {
        this.run("INSERT INTO signups(id,token_hash,code_hash,phone,preferences,provider_id,assigned_number,expires_at) VALUES (?,?,?,?,?,?,?,?)", id, hash(secret), hash(code), phone, JSON.stringify(prefs), registered.id, registered.assignedNumber, expiresAt);
        this.run(`INSERT INTO registrations VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET
          provider_id=excluded.provider_id,owned=MAX(owned,excluded.owned),expires_at=excluded.expires_at`, phone, registered.id, Number(!!registered.created), expiresAt);
      })();
      return { id, token: secret, code, assignedNumber: registered.assignedNumber, expiresAt };
    });
  }
  signupStatus(id: string, secret: string) {
    const row = this.get<SignupRow>("SELECT * FROM signups WHERE id=? AND token_hash=?", id, hash(secret));
    if (!row || (!row.activated && row.expires_at <= this.now())) throw new PublicError(410, "This signup has expired. Start again to get a new code.");
    return { activated: !!row.activated };
  }
  private accountForToken(secret: string): AccountRow {
    const row = this.get<AccountRow>("SELECT a.* FROM accounts a JOIN sessions s ON s.phone=a.phone WHERE s.token_hash=? AND s.expires_at>?", hash(secret), this.now());
    if (!row || (this.deps.ownerPhone && row.phone !== this.deps.ownerPhone)) throw new PublicError(401, "Connect your number again to manage its settings.");
    return row;
  }
  account(secret: string): MessageAccount {
    const row = this.accountForToken(secret);
    return { preferences: JSON.parse(row.preferences), paused: !!row.paused, deleting: !!row.deleting, assignedNumber: row.assigned_number };
  }
  async update(secret: string, input: unknown) {
    const account = this.accountForToken(secret);
    if (account.deleting) throw new PublicError(409, "Disconnection is pending. Retry disconnecting before reconnecting.");
    this.limit(`settings:${account.phone}`, 20, 3600000);
    const prefs = preferences(input);
    prefs.track.timezone = await this.deps.timezone(prefs.track);
    new Intl.DateTimeFormat("en", { timeZone: prefs.track.timezone }).format();
    // Recheck after the network await in case the session was revoked.
    this.accountForToken(secret);
    this.db.transaction(() => {
      if (!this.run("UPDATE accounts SET preferences=?,updated_at=?,revision=revision+1 WHERE phone=? AND revision=?", JSON.stringify(prefs), this.now(), account.phone, account.revision).changes) throw new PublicError(409, "Your preferences changed while saving. Reopen settings and try again.");
      this.run("UPDATE outbox SET status='cancelled' WHERE phone=? AND status IN ('pending','building') AND kind!='control'", account.phone);
    })();
    return this.account(secret);
  }
  async remove(secret: string) {
    return this.registrationLock(async () => {
      const account = this.accountForToken(secret);
      this.db.transaction(() => {
        this.run("UPDATE accounts SET paused=1,deleting=1,revision=revision+1 WHERE phone=?", account.phone);
        this.run("UPDATE outbox SET status='cancelled' WHERE phone=? AND status IN ('pending','building')", account.phone);
        this.run("DELETE FROM signups WHERE phone=?", account.phone);
      })();
      await this.deps.provider.remove(account.provider_id);
      this.db.transaction(() => {
        this.run("DELETE FROM registrations WHERE phone=?", account.phone);
        this.run("DELETE FROM accounts WHERE phone=?", account.phone);
      })();
    });
  }
  resume(secret: string) {
    const account = this.accountForToken(secret);
    if (account.deleting) throw new PublicError(409, "Disconnection is pending.");
    this.run("UPDATE accounts SET paused=0,revision=revision+1,updated_at=? WHERE phone=?", this.now(), account.phone);
    return this.account(secret);
  }
  private enqueue(id: string, phone: string, kind: Job["kind"], body: string | null) {
    this.run(`INSERT INTO outbox(id,phone,kind,body,next_at,created_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET status='pending',body=excluded.body,next_at=excluded.next_at,created_at=excluded.created_at,attempts=0
      WHERE outbox.status='cancelled' AND outbox.kind='morning'`, id, phone, kind, body, this.now(), this.now());
  }
  private acknowledge(id: string, phone: string, body: string) {
    try { this.limit(`control:${phone}`, 10, 3600000); }
    catch (error) { if (error instanceof PublicError && error.status === 429) return; throw error; }
    this.enqueue(id, phone, "control", body);
  }
  receive(message: Inbound) {
    if (this.deps.ownerPhone && message.sender !== this.deps.ownerPhone) return;
    this.db.transaction(() => {
      if (!this.run("INSERT OR IGNORE INTO inbox VALUES (?,?)", message.id, this.now()).changes) return;
      const command = message.text.trim();
      const join = command.match(/^JOIN\s+([A-F0-9]{16})$/i);
      if (join) {
        const signup = this.get<SignupRow>("SELECT * FROM signups WHERE code_hash=? AND phone=? AND expires_at>? AND activated=0", hash(join[1].toUpperCase()), message.sender, this.now());
        if (!signup) return;
        this.run(`INSERT INTO accounts(phone,provider_id,assigned_number,preferences,paused,updated_at) VALUES (?,?,?,?,0,?) ON CONFLICT(phone) DO UPDATE SET
          provider_id=excluded.provider_id,assigned_number=excluded.assigned_number,preferences=excluded.preferences,paused=0,updated_at=excluded.updated_at,revision=accounts.revision+1`, signup.phone, signup.provider_id, signup.assigned_number, signup.preferences, this.now());
        this.run("DELETE FROM sessions WHERE phone=?", signup.phone);
        this.run("INSERT INTO sessions VALUES (?,?,?)", signup.token_hash, signup.phone, this.now() + 90 * DAY);
        this.run("DELETE FROM signups WHERE phone=? AND id!=?", signup.phone, signup.id);
        this.run("UPDATE signups SET activated=1 WHERE id=?", signup.id);
        this.run("DELETE FROM registrations WHERE phone=?", signup.phone);
        this.run("UPDATE outbox SET status='cancelled' WHERE phone=? AND status IN ('pending','building')", signup.phone);
        const prefs: MessagePreferences = JSON.parse(signup.preferences);
        this.enqueue(`reply:${message.id}`, signup.phone, "control", `GripCast is connected for ${prefs.track.name}. Text CONDITIONS for the forecast. Morning texts are ${prefs.mornings.enabled ? `on at ${prefs.mornings.time} (${prefs.track.timezone}) on your selected days` : "off"}. Text STOP to pause messages. Manage your track and schedule at ${this.deps.website}`);
        return;
      }
      const account = this.get<AccountRow>("SELECT * FROM accounts WHERE phone=?", message.sender);
      if (!account || account.deleting) return;
      if (/^(STOP|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(command)) {
        this.run("UPDATE accounts SET paused=1,updated_at=?,revision=revision+1 WHERE phone=?", this.now(), account.phone);
        this.run("UPDATE outbox SET status='cancelled' WHERE phone=? AND status IN ('pending','building')", account.phone);
        this.acknowledge(`reply:${message.id}`, account.phone, "GripCast messages are paused. Text START to resume your saved preferences.");
      } else if (/^START$/i.test(command)) {
        this.run("UPDATE accounts SET paused=0,updated_at=?,revision=revision+1 WHERE phone=?", this.now(), account.phone);
        this.acknowledge(`reply:${message.id}`, account.phone, "GripCast is active again with your saved preferences. Text CONDITIONS for your track, or STOP to pause.");
      } else if (!account.paused && /^(CONDITIONS|WEATHER|FORECAST)$/i.test(command)) {
        try { this.limit(`conditions:${account.phone}`, 10, 3600000); }
        catch (error) { if (error instanceof PublicError && error.status === 429) return; throw error; }
        this.enqueue(`reply:${message.id}`, account.phone, "reply", null);
      } else if (/^HELP$/i.test(command)) {
        this.acknowledge(`reply:${message.id}`, account.phone, `Text CONDITIONS for your track, STOP to pause, or START to resume. Choose your track and morning schedule at ${this.deps.website}`);
      }
    })();
  }
  schedule() {
    for (const account of this.all<AccountRow>("SELECT * FROM accounts WHERE paused=0")) {
      if (this.deps.ownerPhone && account.phone !== this.deps.ownerPhone) continue;
      const prefs: MessagePreferences = JSON.parse(account.preferences);
      if (!prefs.mornings.enabled) continue;
      const local = localTime(this.now(), prefs.track.timezone);
      const [h, m] = prefs.mornings.time.split(":").map(Number);
      const elapsed = local.minutes - (h * 60 + m);
      if (elapsed < 0 || elapsed >= 60 || !prefs.mornings.weekdays.includes(local.weekday)) continue;
      this.enqueue(`morning:${hash(account.phone)}:${local.date}`, account.phone, "morning", null);
    }
  }
  async drain(maximum = 10) {
    const jobs = this.all<Job>("SELECT * FROM outbox WHERE status='pending' AND next_at<=? ORDER BY created_at LIMIT ?", this.now(), maximum);
    for (const job of jobs) {
      if (!this.run("UPDATE outbox SET status='building',attempts=attempts+1 WHERE id=? AND status='pending'", job.id).changes) continue;
      try {
        const account = this.get<AccountRow>("SELECT * FROM accounts WHERE phone=?", job.phone);
        const prefs: MessagePreferences | null = account ? JSON.parse(account.preferences) : null;
        if (!account || !prefs || (this.deps.ownerPhone && job.phone !== this.deps.ownerPhone) || (job.kind !== "control" && (account.paused || this.now() - job.created_at > 3600000)) || (job.kind === "morning" && !prefs.mornings.enabled)) {
          this.run("UPDATE outbox SET status='cancelled' WHERE id=?", job.id); continue;
        }
        const body = job.body || await this.deps.digest(prefs.track);
        const send = await this.deps.provider.prepare(job.phone);
        // STOP or a preference change may arrive while the forecast is loading.
        if (!this.run("UPDATE outbox SET status='sending',body=? WHERE id=? AND status='building'", body, job.id).changes) continue;
        try {
          const messageId = await send(body);
          if (!messageId) throw new Error("Missing dispatch acknowledgement");
          this.run("UPDATE outbox SET status='sent',provider_message_id=? WHERE id=?", messageId, job.id);
        } catch {
          this.run("UPDATE outbox SET status='uncertain' WHERE id=?", job.id);
        }
      } catch {
        this.run("UPDATE outbox SET status=?,next_at=? WHERE id=? AND status='building'", job.attempts >= 4 ? "failed" : "pending", this.now() + Math.min(300000, 10000 * 2 ** job.attempts), job.id);
      }
    }
  }
  health() {
    return this.all<{ status: string; count: number }>("SELECT status,COUNT(*) AS count FROM outbox GROUP BY status");
  }
  async cleanupRegistrations() {
    return this.registrationLock(async () => {
      const expired = this.all<{ phone: string; provider_id: string; owned: number }>("SELECT * FROM registrations WHERE expires_at<? AND phone NOT IN (SELECT phone FROM accounts)", this.now());
      for (const row of expired) {
        if (row.owned) {
          try { await this.deps.provider.remove(row.provider_id); }
          catch { continue; }
        }
        this.run("DELETE FROM registrations WHERE phone=?", row.phone);
        this.run("DELETE FROM signups WHERE phone=? AND activated=0", row.phone);
      }
    });
  }
  prune() {
    this.run("DELETE FROM signups WHERE expires_at<?", this.now() - DAY);
    this.run("DELETE FROM sessions WHERE expires_at<?", this.now());
    this.run("DELETE FROM limits WHERE expires_at<?", this.now());
    this.run("DELETE FROM inbox WHERE received_at<?", this.now() - 30 * DAY);
    this.run("DELETE FROM outbox WHERE created_at<? AND status NOT IN ('pending','building','sending')", this.now() - 30 * DAY);
  }
}

export function localTime(now: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)!.value;
  return { date: `${part("year")}-${part("month")}-${part("day")}`, minutes: Number(part("hour")) * 60 + Number(part("minute")), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday")) };
}
