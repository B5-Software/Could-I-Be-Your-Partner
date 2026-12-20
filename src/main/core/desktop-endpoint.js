/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const wire = require('../../shared/wire-values');

// Separate from the WebUI RPC registry. A backend owner may serve a native
// window directly, or another local process authenticated by owner discovery.
module.exports = function createDesktopEndpoint({ desktopTools, avatarPresets, avatarGenerate }) {
  function connect(publish) {
    let tools;
    return {
      request(channel, ...args) {
        switch (channel) {
          case 'window:toolHost':
            if (args[0] === 'ready') {
              tools?.close();
              tools = desktopTools.connect((call) => publish('window:toolCall', call));
              return;
            }
            if (!tools) throw Error('Desktop not initialized');
            return tools.request(...args);
          case 'window:avatarPresets':
            return avatarPresets(...args);
          case 'window:avatarGenerate':
            return avatarGenerate(args[0]);
          default:
            throw Error('Unknown desktop capability');
        }
      },
      close() {
        tools?.close();
        tools = null;
      },
    };
  }

  function accept(socket) {
    let active = 0;
    function write(value) {
      if (socket.readyState !== 1) return;
      socket.send(JSON.stringify(value, wire.replacer));
    }
    const connection = connect((channel, payload) => write({ channel, payload }));
    socket.on('error', () => {});
    socket.once('close', () => connection.close());
    socket.on('message', async (data, binary) => {
      if (binary || active >= 64) return socket.close(1008);
      let id;
      active++;
      try {
        const request = JSON.parse(data.toString(), wire.reviver);
        if (!Number.isSafeInteger(request?.id) || !Array.isArray(request.args))
          return socket.close(1008);
        id = request.id;
        const result = await connection.request(request.channel, ...request.args);
        write({ id, result });
      } catch (error) {
        if (id === undefined) socket.close(1007);
        else write({ id, error: error.message });
      } finally {
        active--;
      }
    });
  }
  return { connect, accept };
};
