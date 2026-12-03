import fs from 'node:fs';
import path from 'node:path';

/**
 * Development and tests only. mongod on Windows needs the Visual C++ runtime. When it is not installed,
 * this process looks for the copy that ships with Microsoft Edge. Installing vc_redist.x64 is the proper fix.
 */
export function ensureWindowsRuntime() {
  if (process.platform !== 'win32' || fs.existsSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/vcruntime140_1.dll'))) return;
  const base = path.join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft/Edge/Application');
  const dir = fs.existsSync(base) ? fs.readdirSync(base).map((d) => path.join(base, d)).find((d) => fs.existsSync(path.join(d, 'vcruntime140_1.dll')) && fs.existsSync(path.join(d, 'msvcp140.dll'))) : undefined;
  if (dir) process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
}
