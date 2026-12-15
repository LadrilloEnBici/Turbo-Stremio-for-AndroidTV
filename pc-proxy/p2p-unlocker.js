'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const readline = require('readline');

const PRESETS = {
  '1': {
    name: 'Sin Limite (Fibra 500-1000 Mbps — PC Server)',
    settings: {
      btMaxConnections: 400,
      btHandshakeTimeout: 20000,
      btRequestTimeout: 4000,
      btDownloadSpeedSoftLimit: 52428800,   // 50 MB/s
      btDownloadSpeedHardLimit: 104857600,  // 100 MB/s (800 Mbps)
      btMinPeersForStable: 15,
      cacheSize: 10737418240,               // 10 GB
    },
  },
  '2': {
    name: 'Turbo Equilibrado (Wi-Fi / TV Box)',
    settings: {
      btMaxConnections: 200,
      btHandshakeTimeout: 20000,
      btRequestTimeout: 4000,
      btDownloadSpeedSoftLimit: 26214400,   // 25 MB/s
      btDownloadSpeedHardLimit: 62914560,   // 60 MB/s (480 Mbps)
      btMinPeersForStable: 10,
      cacheSize: 5368709120,                // 5 GB
    },
  },
  '3': {
    name: 'Extremo (Maximo absoluto)',
    settings: {
      btMaxConnections: 600,
      btHandshakeTimeout: 25000,
      btRequestTimeout: 5000,
      btDownloadSpeedSoftLimit: 104857600,  // 100 MB/s
      btDownloadSpeedHardLimit: 209715200,  // 200 MB/s (1.6 Gbps)
      btMinPeersForStable: 20,
      cacheSize: 10737418240,               // 10 GB
    },
  },
};

function getLanIP() {
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    if (/vethernet|wsl|hyper-v|virtual|vmware|vbox|docker/i.test(name)) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal && info.address.startsWith('192.168.')) {
        return info.address;
      }
    }
  }
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) return info.address;
    }
  }
  return '127.0.0.1';
}

function getServerSettingsPath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'stremio', 'stremio-server', 'server-settings.json');
}

function httpJson(method, urlStr, payload) {
  return new Promise((resolve, reject) => {
    const body = payload ? JSON.stringify(payload) : null;
    const req = http.request(
      urlStr,
      {
        method,
        headers: body
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
            }
          : {},
        timeout: 6000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 120)}`));
          }
          try {
            resolve(text ? JSON.parse(text) : {});
          } catch (_) {
            resolve({ raw: text });
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timeout conectando con stremio-server')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function applyToLocalPC(preset) {
  const settingsPath = getServerSettingsPath();
  let appliedViaApi = false;

  // 1. Try live HTTP API if Stremio PC is currently running
  try {
    await httpJson('POST', 'http://127.0.0.1:11470/settings', preset.settings);
    const verify = await httpJson('GET', 'http://127.0.0.1:11470/settings');
    const v = (verify && verify.values) || verify || {};
    console.log('\n[OK] Aplicado en vivo al Stremio PC que esta corriendo (127.0.0.1:11470):');
    console.log(`     btMaxConnections         = ${v.btMaxConnections}`);
    console.log(`     btDownloadSpeedSoftLimit = ${((v.btDownloadSpeedSoftLimit || 0) / 1048576).toFixed(1)} MB/s`);
    console.log(`     btDownloadSpeedHardLimit = ${((v.btDownloadSpeedHardLimit || 0) / 1048576).toFixed(1)} MB/s`);
    console.log(`     cacheSize                = ${((v.cacheSize || 0) / 1073741824).toFixed(1)} GB`);
    appliedViaApi = true;
  } catch (_) {
    // Stremio PC not running; edit file directly
  }

  // 2. Also update server-settings.json on disk if not updated via live API
  if (!appliedViaApi) {
    const dir = path.dirname(settingsPath);
    fs.mkdirSync(dir, { recursive: true });
    let current = {};
    if (fs.existsSync(settingsPath)) {
      try {
        current = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      } catch (_) {
        current = {};
      }
    }
    const updated = { ...current, ...preset.settings };
    fs.writeFileSync(settingsPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    console.log(`\n[OK] Guardado directamente en: ${settingsPath}`);
    console.log('     Abri Stremio en esta PC para que tome la configuracion sin limite.');
  }

  const lanIp = getLanIP();
  console.log('\n--------------------------------------------------------------');
  console.log('  Para usar tu PC como servidor P2P desde el Android TV:');
  console.log('  1. Deja Stremio abierto en esta PC.');
  console.log(`  2. En Stremio de tu Android TV -> Ajustes -> Servidor -> URL:`);
  console.log(`     http://${lanIp}:11470`);
  console.log('--------------------------------------------------------------\n');
}

async function applyToRemoteTV(tvIp, preset) {
  const url = `http://${tvIp.trim()}:11470/settings`;
  console.log(`\nConectando a ${url} ...`);
  // On Android TV keep cache modest unless user overrides
  const tvSettings = {
    ...preset.settings,
    btMaxConnections: Math.min(preset.settings.btMaxConnections, 300),
    cacheSize: 2147483648, // 2 GB safe default for TV storage
  };
  await httpJson('POST', url, tvSettings);
  const verify = await httpJson('GET', url);
  const v = (verify && verify.values) || verify || {};
  console.log('[OK] Limites desbloqueados directamente en tu Android TV:');
  console.log(`     btMaxConnections         = ${v.btMaxConnections}`);
  console.log(`     btDownloadSpeedSoftLimit = ${((v.btDownloadSpeedSoftLimit || 0) / 1048576).toFixed(1)} MB/s`);
  console.log(`     btDownloadSpeedHardLimit = ${((v.btDownloadSpeedHardLimit || 0) / 1048576).toFixed(1)} MB/s`);
}

async function main() {
  console.log('==============================================================');
  console.log('  STREMIO P2P UNLOCKER — Destrabador de Velocidad (Sin Debrid)');
  console.log('==============================================================');
  console.log('Elegi un perfil:');
  for (const [k, p] of Object.entries(PRESETS)) {
    console.log(`  [${k}] ${p.name}`);
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((r) => rl.question(q, r));

  try {
    const choice = (await ask('\nPerfil [1/2/3] (Enter = 1): ')).trim() || '1';
    const preset = PRESETS[choice] || PRESETS['1'];

    const target = (await ask('Aplicar en: [P] Esta PC (para usar como server) o [T] IP de tu Android TV (Enter = P): '))
      .trim()
      .toLowerCase();

    if (target === 't') {
      const tvIp = await ask('IP del Android TV (ej. 192.168.1.45, con Stremio abierto en el TV): ');
      await applyToRemoteTV(tvIp, preset);
    } else {
      await applyToLocalPC(preset);
    }
  } catch (err) {
    console.error('\n[ERROR]:', err.message);
  } finally {
    rl.close();
  }
}

if (require.main === module) {
  main();
}

module.exports = { PRESETS, getServerSettingsPath };
