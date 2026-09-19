const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

class AddonManager {
  constructor(userDataDir, appRootDir) {
    this.userDataDir = userDataDir;
    this.appRootDir = appRootDir;

    this.userAddonsDir = path.join(this.userDataDir, 'addons');
    this.appAddonsDir = path.join(this.appRootDir, 'addons');
    this.configFile = path.join(this.userDataDir, 'addons-config.json');

    this.ensureDirectories();
    this.config = this.loadConfig();

    // In-memory cache of discovered addons
    this.addons = [];
    this.activeAddons = [];
    this.refreshAddons();
  }

  ensureDirectories() {
    if (!fs.existsSync(this.userAddonsDir)) {
      fs.mkdirSync(this.userAddonsDir, { recursive: true });
    }
    if (!fs.existsSync(this.appAddonsDir)) {
      fs.mkdirSync(this.appAddonsDir, { recursive: true });
    }
  }

  loadConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const raw = fs.readFileSync(this.configFile, 'utf-8');
        return JSON.parse(raw);
      }
    } catch (e) {
      console.warn('[ADDON MANAGER] Failed to load config, resetting:', e.message);
    }
    return {
      enabledAddons: {
        'minecraft-hub': true // Built-in Game Addon enabled by default
      },
      addonSettings: {}
    };
  }

  saveConfig() {
    try {
      fs.writeFileSync(this.configFile, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (e) {
      console.error('[ADDON MANAGER] Failed to save config:', e.message);
    }
  }

  // Define built-in core addons
  getBuiltInAddons() {
    return [
      {
        id: 'minecraft-hub',
        name: 'Minecraft Hub & Launcher',
        version: '8.0.0',
        type: 'game', // Game Addon
        targetGame: 'minecraft',
        targetGameTitle: 'Minecraft',
        author: 'Antigravity Core',
        description: 'Official built-in game addon providing full instance isolation, Modrinth mod browser, 1-click .mrpack installer, offline skin station, and multi-accounts.',
        icon: 'fa-solid fa-cube text-success',
        builtIn: true,
        canUninstall: false,
        permissions: {
          scope: 'game',
          canModifyGlobalLauncher: false,
          canModifyGamePage: true,
          description: 'Scoped to Minecraft game page, instance manager, and launch settings. Cannot modify global launcher layout.'
        },
        enabled: this.config.enabledAddons['minecraft-hub'] !== false
      }
    ];
  }

  // Scan both appAddonsDir and userAddonsDir for addon.json
  refreshAddons() {
    const list = [...this.getBuiltInAddons()];
    const seenIds = new Set(list.map(a => a.id));

    const scanDir = (dir, isUserDir = false) => {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const addonDir = path.join(dir, entry.name);
        const manifestPath = path.join(addonDir, 'addon.json');

        if (fs.existsSync(manifestPath)) {
          try {
            const raw = fs.readFileSync(manifestPath, 'utf-8');
            const manifest = JSON.parse(raw);

            if (!manifest.id || seenIds.has(manifest.id)) continue;

            const normalized = this.normalizeManifest(manifest, addonDir, isUserDir);
            seenIds.add(normalized.id);
            list.push(normalized);
          } catch (err) {
            console.error(`[ADDON MANAGER] Failed to parse manifest in ${addonDir}:`, err.message);
          }
        }
      }
    };

    // Scan app directory first, then user directory
    scanDir(this.appAddonsDir, false);
    scanDir(this.userAddonsDir, true);

    this.addons = list;
    this.activeAddons = list.filter(a => a.enabled);
    return this.addons;
  }

  normalizeManifest(manifest, addonDir, isUserDir) {
    const id = String(manifest.id).trim();
    const rawType = (manifest.type || 'game').toLowerCase().trim();
    const type = ['game', 'launcher', 'hybrid'].includes(rawType) ? rawType : 'game';
    
    // Determine enabled state from config (fallback to manifest.enabled or true)
    let isEnabled = true;
    if (this.config.enabledAddons[id] !== undefined) {
      isEnabled = !!this.config.enabledAddons[id];
    } else if (manifest.enabled !== undefined) {
      isEnabled = !!manifest.enabled;
    }

    // Permission breakdown based on type
    let permissions = {};
    if (type === 'game') {
      permissions = {
        scope: 'game',
        canModifyGlobalLauncher: false,
        canModifyGamePage: true,
        description: `Dedicated Game Addon scoped strictly to "${manifest.targetGameTitle || manifest.targetGame || 'Target Game'}". Cannot modify global launcher internals.`
      };
    } else if (type === 'launcher') {
      permissions = {
        scope: 'launcher',
        canModifyGlobalLauncher: true,
        canModifyGamePage: false,
        description: 'Full Launcher Addon with complete permission to customize the launcher UI, sidebar tabs, styles, and global utilities.'
      };
    } else {
      // hybrid
      permissions = {
        scope: 'hybrid',
        canModifyGlobalLauncher: true,
        canModifyGamePage: true,
        description: 'Hybrid Universal Addon with full launcher permissions AND custom dedicated game launcher support.'
      };
    }

    const scriptFiles = {
      main: manifest.main && fs.existsSync(path.join(addonDir, manifest.main)) ? path.join(addonDir, manifest.main) : null,
      renderer: manifest.renderer && fs.existsSync(path.join(addonDir, manifest.renderer)) ? path.join(addonDir, manifest.renderer) : null,
      styles: manifest.styles && fs.existsSync(path.join(addonDir, manifest.styles)) ? path.join(addonDir, manifest.styles) : null
    };

    return {
      id,
      name: manifest.name || id,
      version: manifest.version || '1.0.0',
      type, // 'game' | 'launcher' | 'hybrid'
      targetGame: (type === 'game' || type === 'hybrid') ? (manifest.targetGame || '').toLowerCase().trim() : null,
      targetGameTitle: manifest.targetGameTitle || (manifest.targetGame ? manifest.targetGame.toUpperCase() : null),
      author: manifest.author || 'Community Developer',
      description: manifest.description || 'No description provided.',
      icon: manifest.icon || (type === 'game' ? 'fa-solid fa-gamepad' : (type === 'launcher' ? 'fa-solid fa-bolt' : 'fa-solid fa-wand-magic-sparkles')),
      addonDir,
      isUserDir,
      builtIn: !!manifest.builtIn,
      canUninstall: !manifest.builtIn,
      permissions,
      scripts: scriptFiles,
      enabled: isEnabled,
      settings: this.config.addonSettings[id] || manifest.defaultSettings || {}
    };
  }

  // Toggle Addon status (Enabled / Disabled)
  toggleAddon(addonId, enable) {
    const addon = this.addons.find(a => a.id === addonId);
    if (!addon) {
      return { success: false, error: `Addon "${addonId}" not found.` };
    }

    const newState = enable !== undefined ? !!enable : !addon.enabled;
    addon.enabled = newState;
    this.config.enabledAddons[addonId] = newState;
    this.saveConfig();

    this.refreshAddons();

    console.log(`[ADDON MANAGER] Addon "${addonId}" toggled to: ${newState ? 'ENABLED' : 'DISABLED'}`);
    return {
      success: true,
      addonId,
      enabled: newState,
      addon
    };
  }

  // Get active client scripts (CSS & JS) for renderer injection
  getActiveClientPayload() {
    this.refreshAddons();
    const payload = {
      styles: [],
      scripts: []
    };

    for (const addon of this.addons) {
      if (!addon.enabled || addon.builtIn) continue;

      // Inject Stylesheet if present
      if (addon.scripts.styles && fs.existsSync(addon.scripts.styles)) {
        try {
          const cssContent = fs.readFileSync(addon.scripts.styles, 'utf-8');
          payload.styles.push({
            addonId: addon.id,
            addonType: addon.type,
            css: cssContent
          });
        } catch (e) {
          console.warn(`[ADDON MANAGER] Failed to read styles for ${addon.id}:`, e.message);
        }
      }

      // Inject Renderer script if present
      if (addon.scripts.renderer && fs.existsSync(addon.scripts.renderer)) {
        try {
          const jsContent = fs.readFileSync(addon.scripts.renderer, 'utf-8');
          payload.scripts.push({
            addonId: addon.id,
            addonName: addon.name,
            addonType: addon.type,
            targetGame: addon.targetGame,
            permissions: addon.permissions,
            js: jsContent
          });
        } catch (e) {
          console.warn(`[ADDON MANAGER] Failed to read renderer script for ${addon.id}:`, e.message);
        }
      }
    }

    return payload;
  }

  // Install Addon from a ZIP archive
  async installFromZip(zipFilePath) {
    if (!fs.existsSync(zipFilePath)) {
      return { success: false, error: 'ZIP file does not exist.' };
    }

    try {
      const zip = new AdmZip(zipFilePath);
      const zipEntries = zip.getEntries();

      // Find addon.json inside archive (either at root or inside a top-level directory)
      let manifestEntry = zipEntries.find(e => e.entryName === 'addon.json' || e.entryName.endsWith('/addon.json'));
      if (!manifestEntry) {
        return { success: false, error: 'Invalid Addon: missing "addon.json" manifest inside ZIP archive.' };
      }

      const manifestContent = JSON.parse(manifestEntry.getData().toString('utf8'));
      if (!manifestContent.id || !manifestContent.name) {
        return { success: false, error: 'Invalid Addon: manifest must contain "id" and "name".' };
      }

      const targetDirName = manifestContent.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const targetDir = path.join(this.userAddonsDir, targetDirName);

      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      fs.mkdirSync(targetDir, { recursive: true });

      // Determine if there is a common prefix folder in the zip
      const prefix = manifestEntry.entryName.includes('/') ? manifestEntry.entryName.split('/')[0] + '/' : '';

      for (const entry of zipEntries) {
        if (entry.isDirectory) continue;
        let relativePath = entry.entryName;
        if (prefix && relativePath.startsWith(prefix)) {
          relativePath = relativePath.substring(prefix.length);
        }
        if (!relativePath) continue;

        const outPath = path.join(targetDir, relativePath);
        const outFolder = path.dirname(outPath);
        if (!fs.existsSync(outFolder)) {
          fs.mkdirSync(outFolder, { recursive: true });
        }
        fs.writeFileSync(outPath, entry.getData());
      }

      // Automatically enable the new addon
      this.config.enabledAddons[manifestContent.id] = true;
      this.saveConfig();
      this.refreshAddons();

      return {
        success: true,
        addonId: manifestContent.id,
        name: manifestContent.name,
        message: `Successfully installed "${manifestContent.name}"!`
      };
    } catch (err) {
      console.error('[ADDON MANAGER] ZIP installation failed:', err);
      return { success: false, error: `Installation failed: ${err.message}` };
    }
  }

  // Install Addon by copying an existing folder
  async installFromFolder(sourceFolderPath) {
    if (!fs.existsSync(sourceFolderPath)) {
      return { success: false, error: 'Source directory does not exist.' };
    }

    const manifestPath = path.join(sourceFolderPath, 'addon.json');
    if (!fs.existsSync(manifestPath)) {
      return { success: false, error: 'Selected folder is not a valid Addon: missing "addon.json".' };
    }

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      if (!manifest.id || !manifest.name) {
        return { success: false, error: 'Addon manifest requires valid "id" and "name".' };
      }

      const targetDirName = manifest.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const targetDir = path.join(this.userAddonsDir, targetDirName);

      // Copy directory recursively
      fs.cpSync(sourceFolderPath, targetDir, { recursive: true, force: true });

      this.config.enabledAddons[manifest.id] = true;
      this.saveConfig();
      this.refreshAddons();

      return {
        success: true,
        addonId: manifest.id,
        name: manifest.name,
        message: `Successfully installed "${manifest.name}" from folder!`
      };
    } catch (err) {
      return { success: false, error: `Folder installation error: ${err.message}` };
    }
  }

  // Uninstall Addon
  uninstallAddon(addonId) {
    const addon = this.addons.find(a => a.id === addonId);
    if (!addon) {
      return { success: false, error: `Addon "${addonId}" not found.` };
    }

    if (addon.builtIn) {
      return { success: false, error: 'Cannot uninstall a built-in core addon. You can disable it instead.' };
    }

    try {
      if (addon.addonDir && fs.existsSync(addon.addonDir)) {
        fs.rmSync(addon.addonDir, { recursive: true, force: true });
      }

      // Also ensure removal from userAddonsDir and appAddonsDir
      const userDir = path.join(this.userAddonsDir, addonId);
      if (fs.existsSync(userDir)) {
        fs.rmSync(userDir, { recursive: true, force: true });
      }
      const appDir = path.join(this.appAddonsDir, addonId);
      if (fs.existsSync(appDir)) {
        fs.rmSync(appDir, { recursive: true, force: true });
      }

      delete this.config.enabledAddons[addonId];
      delete this.config.addonSettings[addonId];
      this.saveConfig();
      this.refreshAddons();

      return {
        success: true,
        addonId,
        message: `Addon "${addon.name}" has been uninstalled.`
      };
    } catch (err) {
      return { success: false, error: `Failed to uninstall addon: ${err.message}` };
    }
  }

  // Scaffold a starter template for developers/users
  createAddonTemplate({ name, id, type, targetGame, description, author }) {
    const safeId = (id || name.toLowerCase().replace(/[^a-z0-9]/g, '-')).replace(/^-+|-+$/g, '');
    const cleanType = ['game', 'launcher', 'hybrid'].includes(type) ? type : 'game';
    const addonDir = path.join(this.userAddonsDir, safeId);

    if (fs.existsSync(addonDir)) {
      return { success: false, error: `An addon with ID "${safeId}" already exists.` };
    }

    fs.mkdirSync(addonDir, { recursive: true });

    const manifest = {
      id: safeId,
      name: name || 'My Custom Addon',
      version: '1.0.0',
      type: cleanType,
      targetGame: (cleanType === 'game' || cleanType === 'hybrid') ? (targetGame || 'my-game').toLowerCase() : null,
      targetGameTitle: (cleanType === 'game' || cleanType === 'hybrid') ? (targetGame || 'My Game') : null,
      author: author || 'Developer',
      description: description || `A custom ${cleanType} addon for Antigravity.`,
      icon: cleanType === 'game' ? 'fa-solid fa-gamepad' : (cleanType === 'launcher' ? 'fa-solid fa-bolt' : 'fa-solid fa-wand-magic-sparkles'),
      main: cleanType !== 'game' ? 'main.js' : null,
      renderer: 'renderer.js',
      styles: 'styles.css',
      enabled: true,
      permissions: {
        scope: cleanType,
        canModifyGlobalLauncher: cleanType !== 'game',
        canModifyGamePage: cleanType !== 'launcher'
      }
    };

    fs.writeFileSync(path.join(addonDir, 'addon.json'), JSON.stringify(manifest, null, 2), 'utf-8');

    // Create starter styles.css
    let starterCss = '';
    if (cleanType === 'game') {
      starterCss = `/* Custom Styles for ${name} Game Launcher */
.custom-game-hub-${safeId} {
  background: radial-gradient(circle at top, rgba(0, 212, 255, 0.15), rgba(15, 17, 23, 0.95));
  border: 1px solid rgba(0, 212, 255, 0.3);
  border-radius: 12px;
  padding: 24px;
  margin: 16px 0;
  color: #fff;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
}
`;
    } else if (cleanType === 'launcher') {
      starterCss = `/* Custom Styles for ${name} Launcher Addon */
:root {
  /* You can override Antigravity design variables here */
  /* --accent-primary: #b026ff; */
}

/* Example: Add glowing highlight to active tab */
.nav-btn.active {
  box-shadow: 0 0 15px rgba(176, 38, 255, 0.4);
}
`;
    } else {
      starterCss = `/* Hybrid Addon Styles for ${name} */
.hybrid-addon-badge-${safeId} {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: linear-gradient(135deg, #ffaa00, #ff5500);
  color: #000;
  font-weight: 700;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 11px;
}
`;
    }
    fs.writeFileSync(path.join(addonDir, 'styles.css'), starterCss, 'utf-8');

    // Create starter renderer.js
    let starterJs = '';
    if (cleanType === 'game') {
      starterJs = `// ${name} - Game Addon
// This script runs with scoped Game API permissions for: "${manifest.targetGameTitle || manifest.targetGame}"

(function() {
  console.log('[GAME ADDON] "${manifest.name}" initialized for game: ${manifest.targetGame}');

  // Register dedicated Game Launcher / Hub
  if (window.AntigravityGameAddonRegistry) {
    window.AntigravityGameAddonRegistry.registerGameHub('${manifest.targetGame}', {
      id: '${safeId}',
      name: '${manifest.name}',
      render: function(container, gameContext) {
        container.innerHTML = \`
          <div class="custom-game-hub-${safeId}">
            <h2>\${gameContext.title || '${manifest.targetGameTitle}'} - Custom Launcher Hub</h2>
            <p>${manifest.description}</p>
            <div style="margin-top: 16px; display: flex; gap: 12px;">
              <button class="primary-btn" id="btn-custom-launch-${safeId}">
                <i class="fa-solid fa-play"></i> Launch with Custom Profiles
              </button>
              <button class="secondary-btn" id="btn-custom-settings-${safeId}">
                <i class="fa-solid fa-gear"></i> Game Settings
              </button>
            </div>
          </div>
        \`;

        document.getElementById('btn-custom-launch-${safeId}')?.addEventListener('click', () => {
          if (window.api && gameContext.id) {
            window.api.runGame(gameContext.id);
          }
        });
      }
    });
  }
})();
`;
    } else if (cleanType === 'launcher') {
      starterJs = `// ${name} - Launcher Addon
// This script has full permissions to customize the launcher UI, sidebar, and themes.

(function() {
  console.log('[LAUNCHER ADDON] "${manifest.name}" initialized with full launcher permissions.');

  if (window.AntigravityLauncherAPI) {
    // Example: Register custom navigation button in the sidebar
    /*
    window.AntigravityLauncherAPI.registerNavButton({
      id: 'btn-${safeId}',
      icon: '${manifest.icon}',
      label: '${manifest.name}',
      onClick: () => {
        alert('Welcome to ${manifest.name}!');
      }
    });
    */

    // Example: Show notification on launcher ready
    if (typeof showToast === 'function') {
      showToast('${manifest.name} Active', 'Launcher Addon successfully loaded.', 'info', 3000);
    }
  }
})();
`;
    } else {
      starterJs = `// ${name} - Hybrid Addon
// Full launcher access + custom game hub support.

(function() {
  console.log('[HYBRID ADDON] "${manifest.name}" initialized (Hybrid Launcher + Game support).');

  // 1. Launcher hook
  if (window.AntigravityLauncherAPI) {
    console.log('Hybrid launcher features active for: ${manifest.name}');
  }

  // 2. Game Hub hook (if target game specified)
  if (window.AntigravityGameAddonRegistry && '${manifest.targetGame}') {
    window.AntigravityGameAddonRegistry.registerGameHub('${manifest.targetGame}', {
      id: '${safeId}',
      name: '${manifest.name}',
      render: function(container, gameContext) {
        container.innerHTML = \`
          <div class="custom-game-hub-${safeId}">
            <span class="hybrid-addon-badge-${safeId}"><i class="fa-solid fa-wand-magic-sparkles"></i> HYBRID ENHANCED</span>
            <h3>\${gameContext.title || 'Game'} Enhanced Hub</h3>
            <p>${manifest.description}</p>
          </div>
        \`;
      }
    });
  }
})();
`;
    }
    fs.writeFileSync(path.join(addonDir, 'renderer.js'), starterJs, 'utf-8');

    // Auto enable and refresh
    this.config.enabledAddons[safeId] = true;
    this.saveConfig();
    this.refreshAddons();

    return {
      success: true,
      addonId: safeId,
      path: addonDir,
      message: `Addon template "${name}" (${cleanType}) created successfully in addons folder.`
    };
  }

  // Save addon settings
  saveAddonSettings(addonId, settings) {
    if (!this.config.addonSettings) this.config.addonSettings = {};
    this.config.addonSettings[addonId] = settings;
    this.saveConfig();
    return { success: true };
  }
}

module.exports = AddonManager;
