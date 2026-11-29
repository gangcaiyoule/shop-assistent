import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// Commander auto-detects Electron and otherwise treats argv[1] (the CLI script)
// as a command. This process is explicitly launched in Node mode, not as a GUI.
if (process.env.ELECTRON_RUN_AS_NODE === '1') Reflect.deleteProperty(process.versions, 'electron')
const entry = createRequire(import.meta.url).resolve('@jackwener/opencli')
process.argv[1] = entry
await import(pathToFileURL(entry).href)
