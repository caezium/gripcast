import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { plugin } from "bun";
import { compile } from "svelte/compiler";

GlobalRegistrator.register({ url: "https://grip.test" });
process.env.VITE_IMESSAGE_URL = "https://api.test";
process.env.VITE_CONTRIBUTE_URL = "";
plugin({ name: "svelte-components", setup(build) {
  build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
    contents: compile(await Bun.file(path).text(), { filename: path, generate: "client", dev: true }).js.code,
    loader: "js",
  }));
} });
