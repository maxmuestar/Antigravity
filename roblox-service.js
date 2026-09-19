const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const { spawn, exec } = require('child_process');
const { shell } = require('electron');

class RobloxService {
  constructor(userDataDir, appRootDir) {
    this.userDataDir = userDataDir;
    this.appRootDir = appRootDir;
    this.robloxDir = path.join(this.userDataDir, 'roblox');
    this.ensureDirectories();

    this.activeDownload = null;
  }

  ensureDirectories() {
    if (!fs.existsSync(this.robloxDir)) {
      fs.mkdirSync(this.robloxDir, { recursive: true });
    }
  }

  // Scan for available Roblox installations
  getStatus() {
    this.ensureDirectories();

    const candidates = [];

    // 1. Check isolated Antigravity folder
    const dedicatedExes = this.findExisInDir(this.robloxDir);
    dedicatedExes.forEach(exePath => {
      const isBlox = path.basename(exePath).toLowerCase().includes('bloxstrap');
      const isInstaller = path.basename(exePath).toLowerCase().includes('installer');
      candidates.push({
        name: isBlox ? 'Bloxstrap (Dedicated Folder)' : (isInstaller ? 'Roblox Installer (Dedicated Folder)' : 'Roblox Player (Dedicated Folder)'),
        path: exePath,
        type: 'isolated',
        isInstaller: isInstaller,
        isBloxstrap: isBlox
      });
    });

    // 2. Check Bloxstrap in AppData
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      const bloxstrapExe = path.join(localAppData, 'Bloxstrap', 'Bloxstrap.exe');
      if (fs.existsSync(bloxstrapExe)) {
        candidates.push({
          name: 'Bloxstrap Custom Bootstrapper',
          path: bloxstrapExe,
          type: 'bloxstrap',
          isInstaller: false,
          isBloxstrap: true
        });
      }

      // Check Fishstrap
      const fishstrapExe = path.join(localAppData, 'Fishstrap', 'Fishstrap.exe');
      if (fs.existsSync(fishstrapExe)) {
        candidates.push({
          name: 'Fishstrap Bootstrapper',
          path: fishstrapExe,
          type: 'fishstrap',
          isInstaller: false,
          isBloxstrap: true
        });
      }

      // Check official Roblox in AppData
      const robloxVersionsDir = path.join(localAppData, 'Roblox', 'Versions');
      if (fs.existsSync(robloxVersionsDir)) {
        const robloxExes = this.findExisInDir(robloxVersionsDir);
        const playerExe = robloxExes.find(e => path.basename(e).toLowerCase() === 'robloxplayerbeta.exe');
        if (playerExe) {
          candidates.push({
            name: 'Official Roblox Player (System)',
            path: playerExe,
            type: 'system',
            isInstaller: false,
            isBloxstrap: false
          });
        }
      }
    }

    // 3. Program Files
    const progFiles = process.env.ProgramFiles || '';
    if (progFiles) {
      const progRoblox = path.join(progFiles, 'Roblox', 'Versions');
      if (fs.existsSync(progRoblox)) {
        const progExes = this.findExisInDir(progRoblox);
        const playerExe = progExes.find(e => path.basename(e).toLowerCase() === 'robloxplayerbeta.exe');
        if (playerExe) {
          candidates.push({
            name: 'Official Roblox (Program Files)',
            path: playerExe,
            type: 'system',
            isInstaller: false,
            isBloxstrap: false
          });
        }
      }
    }

    const hasPlayable = candidates.some(c => !c.isInstaller);
    const isolatedPlayable = candidates.find(c => c.type === 'isolated' && !c.isInstaller);
    const preferred = isolatedPlayable || candidates.find(c => c.isBloxstrap) || candidates.find(c => !c.isInstaller) || candidates[0] || null;

    return {
      installed: hasPlayable || candidates.length > 0,
      hasPlayable: hasPlayable,
      dedicatedFolder: this.robloxDir,
      candidates: candidates,
      activeCandidate: preferred ? preferred.path : null,
      activeName: preferred ? preferred.name : 'Not Installed',
      totalCandidates: candidates.length
    };
  }

  findExisInDir(dir, maxDepth = 3, currentDepth = 0) {
    if (currentDepth > maxDepth || !fs.existsSync(dir)) return [];
    let list = [];
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          list = list.concat(this.findExisInDir(fullPath, maxDepth, currentDepth + 1));
        } else if (entry.name.toLowerCase().endsWith('.exe')) {
          list.push(fullPath);
        }
      }
    } catch (e) {
      // Ignore permission errors in subfolders
    }
    return list;
  }

  // Download Bloxstrap or Official Setup into the isolated folder
  async downloadInstaller(installerType = 'bloxstrap', onProgress) {
    this.ensureDirectories();

    let downloadUrl = '';
    let fileName = '';

    if (installerType === 'bloxstrap') {
      // Bloxstrap latest release from GitHub
      downloadUrl = 'https://github.com/bloxstraplabs/bloxstrap/releases/download/v2.11.4/Bloxstrap-v2.11.4.exe';
      fileName = 'Bloxstrap.exe';
    } else {
      // Official Roblox Player Installer
      downloadUrl = 'https://setup.rbxcdn.com/RobloxPlayerInstaller.exe';
      fileName = 'RobloxPlayerInstaller.exe';
    }

    const destinationPath = path.join(this.robloxDir, fileName);

    console.log(`[ROBLOX SERVICE] Starting download of ${installerType} from ${downloadUrl} to ${destinationPath}`);

    return new Promise((resolve, reject) => {
      const startDownload = (urlToFetch, redirectsCount = 0) => {
        if (redirectsCount > 5) {
          return reject(new Error('Too many redirects while downloading Roblox installer.'));
        }

        const client = urlToFetch.startsWith('https') ? https : http;
        const req = client.get(urlToFetch, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Antigravity/8.0.0' } }, (res) => {
          // Handle redirects (GitHub uses 302 for releases)
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            let nextUrl = res.headers.location;
            if (!nextUrl.startsWith('http')) {
              const u = new URL(urlToFetch);
              nextUrl = `${u.origin}${nextUrl}`;
            }
            return startDownload(nextUrl, redirectsCount + 1);
          }

          if (res.statusCode !== 200) {
            return reject(new Error(`Server returned HTTP ${res.statusCode}: ${res.statusMessage}`));
          }

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
          let receivedBytes = 0;
          let lastTime = Date.now();
          let lastBytes = 0;

          const fileStream = fs.createWriteStream(destinationPath);

          res.on('data', (chunk) => {
            receivedBytes += chunk.length;
            fileStream.write(chunk);

            const now = Date.now();
            if (now - lastTime >= 250) {
              const speedBytesPerSec = ((receivedBytes - lastBytes) / (now - lastTime)) * 1000;
              const percent = totalBytes > 0 ? Math.round((receivedBytes / totalBytes) * 100) : 0;

              if (typeof onProgress === 'function') {
                onProgress({
                  type: installerType,
                  receivedBytes,
                  totalBytes,
                  percent,
                  speedBytesPerSec,
                  formattedReceived: (receivedBytes / 1024 / 1024).toFixed(1) + ' MB',
                  formattedTotal: totalBytes > 0 ? (totalBytes / 1024 / 1024).toFixed(1) + ' MB' : 'Unknown',
                  formattedSpeed: (speedBytesPerSec / 1024 / 1024).toFixed(2) + ' MB/s'
                });
              }

              lastTime = now;
              lastBytes = receivedBytes;
            }
          });

          res.on('end', () => {
            fileStream.end();
            console.log(`[ROBLOX SERVICE] Download completed: ${destinationPath}`);
            if (typeof onProgress === 'function') {
              onProgress({
                type: installerType,
                receivedBytes,
                totalBytes,
                percent: 100,
                speedBytesPerSec: 0,
                formattedReceived: (receivedBytes / 1024 / 1024).toFixed(1) + ' MB',
                formattedTotal: (receivedBytes / 1024 / 1024).toFixed(1) + ' MB',
                formattedSpeed: 'Done'
              });
            }
            resolve({
              success: true,
              filePath: destinationPath,
              fileName: fileName,
              installerType: installerType,
              message: `Successfully downloaded ${fileName} to dedicated Roblox folder.`
            });
          });

          res.on('error', (err) => {
            fileStream.end();
            try { fs.unlinkSync(destinationPath); } catch (e) {}
            reject(err);
          });
        });

        req.on('error', (err) => {
          reject(err);
        });
      };

      startDownload(downloadUrl);
    });
  }

  // Run the downloaded installer
  runInstaller(installerPath) {
    const targetExe = installerPath || path.join(this.robloxDir, 'Bloxstrap.exe');
    if (!fs.existsSync(targetExe)) {
      return { success: false, error: `Installer file not found at: ${targetExe}` };
    }

    try {
      console.log(`[ROBLOX SERVICE] Launching installer: ${targetExe}`);
      const child = spawn(targetExe, [], {
        detached: true,
        stdio: 'ignore',
        cwd: path.dirname(targetExe)
      });
      child.unref();
      return { success: true, message: `Started ${path.basename(targetExe)} installer.` };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // Launch Roblox directly with arguments or specific experience
  launch({ placeId, launchPath } = {}) {
    const status = this.getStatus();
    let targetExe = launchPath;

    if (!targetExe) {
      targetExe = status.activeCandidate;
    }

    // Prepare command-line arguments and protocol string
    const cleanPlaceId = placeId ? String(placeId).replace(/[^0-9]/g, '') : '';
    const robloxProtocol = cleanPlaceId
      ? `roblox://experiences/start?placeId=${cleanPlaceId}`
      : 'roblox://';

    // If an executable exists on the machine, spawn it directly
    if (targetExe && fs.existsSync(targetExe)) {
      try {
        const isBlox = path.basename(targetExe).toLowerCase().includes('bloxstrap') ||
                       path.basename(targetExe).toLowerCase().includes('fishstrap');
        const isInstaller = path.basename(targetExe).toLowerCase().includes('installer');

        if (isInstaller) {
          return this.runInstaller(targetExe);
        }

        let args = [];
        if (cleanPlaceId) {
          if (isBlox) {
            args = ['-player', robloxProtocol];
          } else {
            args = ['--app', `roblox-player:1+launchmode:play+gameinfo:${cleanPlaceId}+launchtime:${Date.now()}`];
          }
        } else {
          args = ['--app'];
        }

        console.log(`[ROBLOX SERVICE] Spawning: "${targetExe}" with args:`, args);
        const child = spawn(targetExe, args, {
          detached: true,
          stdio: 'ignore',
          cwd: path.dirname(targetExe)
        });
        child.unref();

        return {
          success: true,
          method: 'spawn',
          path: targetExe,
          message: cleanPlaceId ? `Launched Place ${cleanPlaceId} via ${path.basename(targetExe)}` : `Launched Roblox Desktop via ${path.basename(targetExe)}`
        };
      } catch (spawnErr) {
        console.warn('[ROBLOX SERVICE] Spawn failed, falling back to protocol open:', spawnErr.message);
      }
    }

    // Fallback: Open protocol using Windows shell
    try {
      shell.openExternal(robloxProtocol);
      return {
        success: true,
        method: 'protocol',
        protocol: robloxProtocol,
        message: cleanPlaceId ? `Connecting to Roblox Experience ${cleanPlaceId}...` : 'Starting Roblox Desktop Player...'
      };
    } catch (protocolErr) {
      return {
        success: false,
        error: `Could not launch Roblox: ${protocolErr.message}. Please click 'Download & Install' to install Roblox into your Antigravity folder.`
      };
    }
  }

  // Open the dedicated folder in Windows Explorer
  async openFolder() {
    this.ensureDirectories();
    try {
      await shell.openPath(this.robloxDir);
      return { success: true, folder: this.robloxDir };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
}

module.exports = RobloxService;
