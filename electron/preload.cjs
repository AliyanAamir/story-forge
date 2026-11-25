const {contextBridge, ipcRenderer, webUtils} = require('electron');

const CALLS = ['projects:list', 'project:open', 'project:reveal', 'project:trash', 'op', 'undo', 'redo', 'media:pick', 'media:import', 'media:remove', 'media:cutout', 'clip:behind-text', 'media:reveal', 'media:open', 'clip:freeze', 'history:files', 'window:fullscreen', 'canvas:meta', 'canvas:list', 'canvas:get', 'canvas:save', 'canvas:delete', 'canvas:run', 'canvas:state', 'canvas:templates', 'canvas:save-template', 'canvas:delete-template', 'canvas:draft', 'queue:list', 'queue:cancel', 'queue:cancel-queued', 'queue:clear', 'agent:plan', 'agent:build', 'agent:edit', 'agent:stop', 'agent:retry', 'agents:remove', 'agent:stop-one', 'agent:answer', 'agent:message', 'agent:log', 'agent:orchestrate', 'suggest:complete', 'agent:soundtrack', 'agent:visual', 'agent:slop', 'scene:texts', 'scene:set-texts', 'agent:inspire', 'agents:save', 'agents:export', 'agents:import', 'agents:personas', 'agents:rules', 'agents:delete', 'skills:list', 'skills:toggle', 'skills:add-folder', 'skills:add-repo', 'skills:remove', 'library:remove-ref', 'space:exports', 'space:open', 'space:reveal', 'space:links', 'space:summary', 'space:save-link', 'space:remove-link', 'space:study', 'space:actions', 'space:action-facets', 'agents:clear', 'export', 'export:stop', 'fonts:list', 'fonts:add', 'fonts:remove', 'media:clean', 'export:formats', 'reveal', 'history', 'restore', 'library:get', 'library:sync', 'auth:get', 'auth:set', 'auth:test', 'settings:get', 'settings:set', 'open:external', 'usage:summary', 'higgsfield:status', 'higgsfield:connect', 'higgsfield:refresh', 'higgsfield:disconnect'];
const EVENTS = ['project', 'agent', 'agents-cleared', 'scenes', 'plan', 'gesture', 'ask', 'export:progress', 'export:end', 'library:progress', 'library:thumb', 'queue', 'library-changed', 'window:fullscreen', 'canvas'];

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
