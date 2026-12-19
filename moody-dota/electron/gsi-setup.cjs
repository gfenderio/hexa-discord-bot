const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const GSI_FILENAME = 'gamestate_integration_moody.cfg';

const GSI_CONFIG_CONTENT = `"Moody Dota Integration Configuration"
{
    "uri"               "http://127.0.0.1:4190/"
    "timeout"           "5.0"
    "buffer"            "0.1"
    "throttle"          "0.25"
    "heartbeat"         "10.0"
    "data"
    {
        "buildings"     "0"
        "provider"      "1"
        "map"           "1"
        "player"        "1"
        "hero"          "1"
        "abilities"     "1"
        "items"         "1"
        "draft"         "1"
        "wearables"     "0"
    }
    "auth"
    {
        "token"         "moody-dota-local-v1"
    }
}
`;

function getSteamPathFromRegistry() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { encoding: 'utf8', timeout: 3000 }
    );
    const match = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
    if (match && match[1]) {
      return match[1].trim().replace(/\//g, path.sep);
    }
  } catch {
    // Steam registry key not found
  }
  return null;
}

function parseLibraryFolders(steamPath) {
  const libraries = [];
  if (!steamPath) return libraries;
  libraries.push(steamPath);

  const vdfPath = path.join(steamPath, 'steamapps', 'libraryfolders.vdf');
  if (!fs.existsSync(vdfPath)) return libraries;

  try {
    const content = fs.readFileSync(vdfPath, 'utf8');
    const regex = /"path"\s+"([^"]+)"/gi;
    let match;
    while ((match = regex.exec(content)) !== null) {
      const libPath = match[1].replace(/\\\\/g, '\\');
      if (!libraries.includes(libPath)) {
        libraries.push(libPath);
      }
    }
  } catch {
    // ignore parse errors
  }
  return libraries;
}

function resolveDotaCfgDir(inputPath) {
  if (!inputPath) return null;
  const normalized = path.resolve(inputPath);

  // Direct gamestate_integration folder
  if (normalized.toLowerCase().endsWith('gamestate_integration')) {
    return normalized;
  }

  // cfg folder
  if (
    normalized.toLowerCase().endsWith(path.join('game', 'dota', 'cfg').toLowerCase()) ||
    fs.existsSync(path.join(normalized, 'gamestate_integration'))
  ) {
    return path.join(normalized, 'gamestate_integration');
  }

  // dota 2 beta root
  const fromRoot = path.join(normalized, 'game', 'dota', 'cfg');
  if (fs.existsSync(fromRoot)) {
    return path.join(fromRoot, 'gamestate_integration');
  }

  // Steam library root
  const fromSteamLib = path.join(
    normalized,
    'steamapps',
    'common',
    'dota 2 beta',
    'game',
    'dota',
    'cfg'
  );
  if (fs.existsSync(fromSteamLib)) {
    return path.join(fromSteamLib, 'gamestate_integration');
  }

  return null;
}

function detectDotaInstallation() {
  const candidates = [];
  const regSteam = getSteamPathFromRegistry();
  if (regSteam) {
    candidates.push(...parseLibraryFolders(regSteam));
  }

  const commonRoots = [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'D:\\SteamLibrary',
    'E:\\Steam',
    'E:\\SteamLibrary',
    'F:\\Steam',
    'F:\\SteamLibrary',
  ];

  for (const root of commonRoots) {
    if (!candidates.includes(root)) {
      candidates.push(root);
    }
  }

  for (const lib of candidates) {
    const dotaRoot = path.join(lib, 'steamapps', 'common', 'dota 2 beta');
    const cfgDir = path.join(dotaRoot, 'game', 'dota', 'cfg');
    if (fs.existsSync(cfgDir)) {
      return {
        found: true,
        dotaRoot,
        gsiDir: path.join(cfgDir, 'gamestate_integration'),
        configFile: path.join(cfgDir, 'gamestate_integration', GSI_FILENAME),
      };
    }
  }

  return {
    found: false,
    dotaRoot: null,
    gsiDir: null,
    configFile: null,
  };
}

function installGsiConfig(customPath = '') {
  let gsiDir = customPath ? resolveDotaCfgDir(customPath) : null;
  let dotaRoot = customPath || null;

  if (!gsiDir) {
    const detected = detectDotaInstallation();
    if (!detected.found) {
      return {
        ok: false,
        error:
          'Folder instalasi Dota 2 tidak ditemukan otomatis. Silakan pilih folder "dota 2 beta" secara manual.',
      };
    }
    gsiDir = detected.gsiDir;
    dotaRoot = detected.dotaRoot;
  }

  try {
    fs.mkdirSync(gsiDir, { recursive: true });
    const targetFile = path.join(gsiDir, GSI_FILENAME);
    fs.writeFileSync(targetFile, GSI_CONFIG_CONTENT, 'utf8');
    return {
      ok: true,
      dotaRoot,
      gsiDir,
      configFile: targetFile,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Gagal menulis file GSI: ${err.message}`,
    };
  }
}

function checkGsiConfigStatus(savedDotaPath = '') {
  let gsiDir = savedDotaPath ? resolveDotaCfgDir(savedDotaPath) : null;
  let dotaRoot = savedDotaPath || null;

  if (!gsiDir) {
    const detected = detectDotaInstallation();
    if (detected.found) {
      gsiDir = detected.gsiDir;
      dotaRoot = detected.dotaRoot;
    }
  }

  if (!gsiDir) {
    return {
      installed: false,
      dotaDetected: false,
      dotaRoot: null,
      configFile: null,
    };
  }

  const configFile = path.join(gsiDir, GSI_FILENAME);
  return {
    installed: fs.existsSync(configFile),
    dotaDetected: true,
    dotaRoot,
    configFile,
  };
}

module.exports = {
  GSI_FILENAME,
  detectDotaInstallation,
  installGsiConfig,
  checkGsiConfigStatus,
};
