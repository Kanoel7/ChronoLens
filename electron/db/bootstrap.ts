import fs from 'fs';
import path from 'path';
import os from 'os';

export interface BootstrapConfig {
  dataDir: string;
}

function getBootstrapPath(): string {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const dir = path.join(appData, 'ChronoLens');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'bootstrap.json');
}

export function getDefaultDataDir(): string {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'ChronoLens');
}

export function loadBootstrapConfig(): BootstrapConfig {
  const filePath = getBootstrapPath();
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<BootstrapConfig>;
      if (parsed.dataDir && typeof parsed.dataDir === 'string') {
        fs.mkdirSync(parsed.dataDir, { recursive: true });
        return { dataDir: parsed.dataDir };
      }
    } catch {
      // fall through to default
    }
  }
  const dataDir = getDefaultDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  saveBootstrapConfig({ dataDir });
  return { dataDir };
}

export function saveBootstrapConfig(cfg: BootstrapConfig): void {
  const filePath = getBootstrapPath();
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cfg, null, 2), 'utf-8');
}
