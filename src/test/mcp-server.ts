/**
 * Test helper: a whole single-session MCP server in one process (no hub),
 * the tools wired to one store and inbox, answers pushed over the channel.
 * Lives under src/test so it stays out of dist.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AgentActivity } from '../core/activity.js';
import type { Inbox } from '../core/inbox.js';
import type { SessionStore } from '../core/store.js';
import { SessionLink } from '../hub/session.js';
import { createFileReader, type FileReader } from '../mcp/files.js';
import { clientRoots, newMcpServer, pushToChannel } from '../mcp/server.js';
import {
  createToolHandlers,
  makeClaim,
  makeEarlierCount,
  TOOL_DEFS,
  type UiController,
} from '../mcp/tools.js';

export interface McpDeps {
  store: SessionStore;
  inbox: Inbox;
  ui: UiController;
  version: string;
  /** Reads image files to attach; defaults to the client's roots (or cwd) and temp folders. */
  readAttachment?: FileReader;
  /** Busy/idle tracker; owned by the caller, who wires onChange to the session. */
  activity?: AgentActivity;
}

export function createMcpServer({
  store,
  inbox,
  ui,
  version,
  readAttachment: injectedReader,
  activity = new AgentActivity(),
}: McpDeps): McpServer {
  const mcp = newMcpServer(version, inbox.mode);
  const projectRoots = () => clientRoots(mcp);

  // One process, one session: every owner is live, so nothing is earlier.
  const isLive = () => true;
  const handlers = createToolHandlers({
    store,
    inbox,
    activity,
    sessionId: inbox.sessionId,
    claim: makeClaim(store, inbox.sessionId, isLive),
    ui,
    readAttachment: injectedReader ?? createFileReader(projectRoots),
    earlierCount: makeEarlierCount(store, inbox.sessionId, isLive),
    isLive,
  });

  mcp.registerTool('ask', TOOL_DEFS.ask, (args, extra) => handlers.ask(args, extra.signal));
  mcp.registerTool('reply', TOOL_DEFS.reply, (args, extra) => handlers.reply(args, extra.signal));
  mcp.registerTool('set_status', TOOL_DEFS.set_status, (args, extra) =>
    handlers.set_status(args, extra.signal),
  );
  mcp.registerTool('summarize', TOOL_DEFS.summarize, (args, extra) =>
    handlers.summarize(args, extra.signal),
  );
  mcp.registerTool('resolve', TOOL_DEFS.resolve, (args, extra) =>
    handlers.resolve(args, extra.signal),
  );
  mcp.registerTool('get_updates', TOOL_DEFS.get_updates, (args, extra) =>
    handlers.get_updates(args, extra.signal),
  );
  mcp.registerTool('list_items', TOOL_DEFS.list_items, (args, extra) =>
    handlers.list_items(args, extra.signal),
  );
  mcp.registerTool('view_images', TOOL_DEFS.view_images, (args, extra) =>
    handlers.view_images(args, extra.signal),
  );
  mcp.registerTool('ui_link', TOOL_DEFS.ui_link, (args, extra) =>
    handlers.ui_link(args, extra.signal),
  );
  mcp.registerTool('hook_activity', TOOL_DEFS.hook_activity, (args, extra) =>
    handlers.hook_activity(args, extra.signal),
  );

  attachChannel(mcp, store, inbox, activity);
  return mcp;
}

/**
 * Push human messages over the channel: a SessionLink (the hub's per-session
 * push logic) whose transport is this MCP connection. Only answers on this
 * session's own cards are pushed.
 */
export function attachChannel(
  mcp: McpServer,
  store: SessionStore,
  inbox: Inbox,
  activity: AgentActivity,
): void {
  if (!inbox.pushEnabled) return;
  const link = new SessionLink({
    id: inbox.sessionId,
    projectKey: '', // single process: no hub project
    parentPid: process.ppid,
    cwd: process.cwd(),
    store,
    inbox,
    activity,
    transport: {
      push: (content, meta) => pushToChannel(mcp, content, meta),
    },
    connected: () => mcp.isConnected(),
  });
  store.subscribe((event) => {
    if (event.type === 'item' && event.message?.author === 'human') {
      link.offer(event.item, event.message);
    }
  });
}
