const path = require('node:path');
const fs = require('node:fs');
const candidates = [process.env.GRAFIK_NODE_MODULES, path.dirname(process.execPath) + '/../node_modules', 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1105-1297-0_26.1105.1297.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules'].filter(Boolean);
exports.lib = name => { try { return require(name); } catch {} for (const root of candidates) {try {return require(path.join(root,name));} catch {}} throw new Error('Install '+name+' or set GRAFIK_NODE_MODULES'); };
