const { app, BrowserWindow, dialog, Menu, Notification, safeStorage, shell } = require('electron')
const path = require('node:path')
app.setName('EpochAtlas')
if (process.platform === 'win32') app.setAppUserModelId('EpochAtlas.Desktop')
let window, server
const seen = new Map()
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    window?.restore()
    window?.focus()
  })
  app
    .whenReady()
    .then(async () => {
      const { serve } = await import('./server.mjs')
      const picker = async ({ file }) => {
        const result = await dialog.showOpenDialog(window, {
          properties: file ? ['openFile'] : ['openDirectory', 'createDirectory'],
        })
        return result.filePaths[0] || null
      }
      function requireVault() {
        if (
          !safeStorage.isEncryptionAvailable() ||
          (process.platform === 'linux' &&
            ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
        )
          throw Error('Unlock an operating system keyring before saving credentials.')
      }
      const desktop = {
        encrypt(text) {
          requireVault()
          return safeStorage.encryptString(text).toString('base64')
        },
        decrypt(value) {
          requireVault()
          return safeStorage.decryptString(Buffer.from(value, 'base64'))
        },
        async openExternal(link) {
          const url = new URL(link)
          if (
            url.origin !== 'https://accounts.google.com' ||
            url.pathname !== '/o/oauth2/v2/auth' ||
            url.username ||
            url.password
          )
            throw Error('Unapproved sign-in address')
          return shell.openExternal(url.href)
        },
      }
      server = await serve({
        desktop,
        picker,
        notify: (p) => {
          const latest = p.alerts?.[0]
          if (!latest) {
            seen.set(p.id, null)
            return
          }
          if (seen.has(p.id) && seen.get(p.id) !== latest.id && Notification.isSupported())
            new Notification({
              title: p.name,
              body: latest.message || latest.type || 'Project updated',
            }).show()
          seen.set(p.id, latest.id)
        },
      })
      Menu.setApplicationMenu(null)
      window = new BrowserWindow({
        title: 'EpochAtlas',
        width: 1480,
        height: 972,
        minWidth: 930,
        minHeight: 640,
        backgroundColor: '#f6f8fb',
        icon: path.join(__dirname, 'dist/icon.png'),
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
      })
      window.webContents.on('will-attach-webview', (event) => event.preventDefault())
      window.webContents.on('will-redirect', (event) => event.preventDefault())
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', (e) => e.preventDefault())
      // Allow the local app to copy a chart or command, never to read the
      // clipboard. The report preview and embedded files receive no access.
      const origin = new URL(server.url).origin
      const mayCopy = (web, permission, details) =>
        permission === 'clipboard-sanitized-write' &&
        web === window?.webContents &&
        details.isMainFrame &&
        URL.canParse(details.requestingUrl) &&
        new URL(details.requestingUrl).origin === origin
      window.webContents.session.setPermissionCheckHandler((web, permission, _origin, details) =>
        mayCopy(web, permission, details),
      )
      window.webContents.session.setPermissionRequestHandler((web, permission, callback, details) =>
        callback(mayCopy(web, permission, details)),
      )
      window.on('close', (e) => {
        if (!server) return
        if (
          server.busy?.() &&
          dialog.showMessageBoxSync(window, {
            type: 'warning',
            message:
              'Managed commands keep running. Closing pauses new queue starts and can interrupt transfers. Keep EpochAtlas open?',
            buttons: ['Keep open', 'Exit'],
            defaultId: 0,
          }) === 0
        )
          e.preventDefault()
      })
      await window.loadURL(server.url)
      if (process.argv.includes('--smoke-test')) {
        await new Promise((resolve) => setTimeout(resolve, 1100))
        const ready = await window.webContents.executeJavaScript('!!document.querySelector("main h1")')
        console.log('Desktop ready', ready)
        app.exit(ready ? 0 : 1)
      }
    })
    .catch((e) => {
      dialog.showErrorBox('Startup failed', e.stack)
      app.quit()
    })
  app.on('window-all-closed', () => app.quit())
}
