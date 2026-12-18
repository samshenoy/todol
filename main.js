const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const http = require('http');

let server;
let mainWindow;

function waitForServer(port, attempts = 40) {
  return new Promise((resolve, reject) => {
    let count = 0;
    const check = () => {
      const req = http.get(`http://127.0.0.1:${port}/`, res => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (++count >= attempts) return reject(new Error('The local app server did not start.'));
        setTimeout(check, 250);
      });
    };
    check();
  });
}

async function createWindow() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  process.env.TODO_DATA_DIR = dataDir;
  server = require('./server');

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const port = server.address().port;
  await waitForServer(port);

  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 720,
    minHeight: 540,
    title: 'Daylist - To-Do',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(createWindow).catch(error => {
  dialog.showErrorBox('Daylist could not start', error.message);
  app.quit();
});

app.on('window-all-closed', () => {
  if (server && server.listening) server.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
