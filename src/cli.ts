// Turn the AI on or off from a terminal:  npm run mode -- on | review | off
import "dotenv/config";
import { QuoClient } from "./quo.js";
import { loadSettings, saveSettings, type Mode } from "./settings.js";

const mode = process.argv[2] as Mode;
if (!["on", "review", "off"].includes(mode)) {
  console.log(`Current mode: ${loadSettings().mode.toUpperCase()}\nUsage: npm run mode -- on | review | off`);
  process.exit(0);
}
const s = loadSettings();
s.mode = mode;
saveSettings(s);
if (s.webhook && process.env.QUO_API_KEY) {
  await new QuoClient(process.env.QUO_API_KEY).setWebhookStatus(s.webhook.id, mode === "off" ? "disabled" : "enabled");
}
console.log(`AI is now ${mode.toUpperCase()}.`);
