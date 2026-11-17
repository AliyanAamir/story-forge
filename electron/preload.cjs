const {contextBridge, ipcRenderer, webUtils} = require('electron');

const CALLS = ['projects:list', 'project:open', 'project:reveal', 'project:trash', 'op', 'undo', 'redo', 'media:pick', 'media:import', 'agent:plan', 'agent:build', 'agent:edit', 'agent:stop', 'agent:retry', 'agent:orchestrate', 'agent:inspire', 'agents:save', 'agents:personas', 'agents:rules', 'agents:delete', 'skills:list', 'skills:toggle', 'skills:add-folder', 'skills:add-repo', 'skills:remove', 'library:remove-ref', 'space:exports', 'space:open', 'space:reveal', 'space:links', 'space:summary', 'space:save-link', 'space:remove-link', 'space:study', 'space:actions', 'space:action-facets', 'agents:clear', 'export', 'export:formats', 'reveal', 'history', 'restore', 'library:get', 'library:sync', 'auth:get', 'auth:set', 'auth:test', 'settings:get', 'settings:set', 'open:external'];
const EVENTS = ['project', 'agent', 'agents-cleared', 'scenes', 'plan', 'gesture', 'export:progress', 'library:progress', 'library:thumb'];

contextBridge.exposeInMainWorld('studio', {
  call: (channel, ...args) => {
    if (!CALLS.includes(channel)) throw new Error(`Blocked call ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  on: (channel, cb) => {
    if (!EVENTS.includes(channel)) throw new Error(`Blocked event ${channel}`);
    const fn = (_e, data) => cb(data);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
});
