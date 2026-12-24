// Instrument only the opt-in smoke run. Include untouched modules at zero.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import coverage from "istanbul-lib-coverage";
import instrument from "istanbul-lib-instrument";

const map = coverage.createCoverageMap({});
const scripts = new Map();
const ui = new URL("../crates/server/ui/", import.meta.url);
for (const name of readdirSync(ui).filter(name => name.endsWith(".js"))) {
  const tool = instrument.createInstrumenter({ esModules: true, coverageGlobalScope: "globalThis", coverageGlobalScopeFunc: false });
  let body = tool.instrumentSync(readFileSync(new URL(name, ui), "utf8"), "crates/server/ui/" + name);
  map.addFileCoverage(tool.lastFileCoverage());
  // The graph can terminate a layout worker as soon as it sees done.
  if (name === "layout.js") body = `
    const send = self.postMessage.bind(self);
    self.postMessage = message => {
      if (message.done) send({ workerCoverage: self.__coverage__ });
      send(message);
    };
  ` + body;
  scripts.set(name, body);
}

export async function track(page) {
  await page.addInitScript(() => {
    window.completed = [];
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", e => {
          if (e.data?.workerCoverage) {
            e.stopImmediatePropagation();
            window.completed.push(e.data.workerCoverage);
          }
        });
      }
    };
  });
  await page.route("**/*.js", route => {
    const body = scripts.get(new URL(route.request().url()).pathname.split("/").pop());
    return body ? route.fulfill({ contentType: "text/javascript", body }) : route.continue();
  });
  page.collect = async () => {
    const [main, workers] = await page.evaluate(() => [window.__coverage__, window.completed]);
    if (!main) throw Error("missing Istanbul coverage");
    map.merge(main);
    for (const worker of workers) map.merge(worker);
    writeFileSync(process.env.JS_REPORT, JSON.stringify(map));
  };
  const close = page.close.bind(page);
  page.close = async () => {
    await page.collect();
    await close();
  };
}
