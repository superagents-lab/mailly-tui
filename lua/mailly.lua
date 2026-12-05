-- mailly-tui in Rex: your Mailly inbox in a pane below your agents.
--
-- `mly rex install` loads this from Rex's config (init.lua):
--
--   dofile("/path/to/lua/mailly.lua").setup({ bin = { "/path/to/node", "/path/to/mailly-tui.js" } })
--
-- The inbox is a terminal program (`mly`) in a pane; these actions only open it.
-- Nothing here can send mail.
--
-- setup options:
--   bin   the command that runs mailly-tui, as a list
--   keys  { open = "cmd+shift+m", tab = "...", drafts = "...", thread = "..." }; none by default
--   split "below" (default) or "right": where Mailly: Open Inbox puts the pane. Below keeps the
--         window's full width, so the list and the mail fit side by side (mly needs 100 columns).

local M = {}

local SHELL = "com.superlogical.terminal.shell"
local LABEL = "Mailly"

function M.setup(opts)
  opts = opts or {}
  local bin = opts.bin or { "mly" }
  if type(bin) == "string" then bin = { bin } end
  local beside = opts.split == "right"

  local function argv(...)
    local out = {}
    for _, part in ipairs(bin) do out[#out + 1] = part end
    for _, part in ipairs({ ... }) do out[#out + 1] = part end
    return out
  end

  -- mly signs in and keeps its token on this Mac; a remote host would have neither.
  local function local_only(ctx)
    if ctx.server ~= nil then
      error("Mailly: open it from a session on this Mac. Remote hosts aren't supported yet.", 0)
    end
  end

  local function pane(label, command)
    return { block = { flavor = SHELL, label = label, options = { command = command } } }
  end

  -- The Mailly pane already in the focused pane's window, if there is one.
  local function existing(ctx)
    local listed = rex.session.list_blocks{}
    if type(listed) ~= "table" or type(listed.blocks) ~= "table" then return nil end
    local window
    for _, block in ipairs(listed.blocks) do
      if block.block_id == ctx.block_id then window = block.window_id end
    end
    for _, block in ipairs(listed.blocks) do
      if block.label == LABEL and block.placement == "placed" and block.window_id == window then
        return block.block_id
      end
    end
    return nil
  end

  local function open_tab(command)
    local _, err = rex.session.new_window{ label = LABEL, layout = pane(LABEL, command), focus = true }
    if err ~= nil then error("Mailly: couldn't open a tab: " .. tostring(err), 0) end
  end

  local function open_layer(ctx, label, command)
    local listed = rex.session.list_blocks{}
    local req = { bounds = { 0.08, 0.06, 0.84, 0.86 }, focus = true, layout = pane(label, command) }
    if type(listed) == "table" and type(listed.blocks) == "table" then
      for _, block in ipairs(listed.blocks) do
        if block.block_id == ctx.block_id then req.window_id = block.window_id end
      end
    end
    local _, err = rex.session.new_layer(req)
    if err ~= nil then error("Mailly: couldn't open a layer: " .. tostring(err), 0) end
  end

  rex.action{
    name = "mailly_open",
    title = "Mailly: Open Inbox",
    description = "Your Mailly inbox in a pane below this one, or focus the one already open in this tab.",
    category = "Mailly",
    keywords = "mailly mail email inbox mly reply drafts",
    run = function(ctx)
      local_only(ctx)
      local found = existing(ctx)
      if found ~= nil then
        rex.session.focus_block{ block_id = found }
        return
      end
      if ctx.block_id == nil then return open_tab(argv()) end
      local _, err = rex.session.new_split{
        anchor_id = ctx.block_id,
        direction = beside and "horizontal" or "vertical",
        side = "after",
        focus = true,
        layout = pane(LABEL, argv()),
      }
      if err ~= nil then error("Mailly: couldn't open a pane: " .. tostring(err), 0) end
    end,
  }

  rex.action{
    name = "mailly_tab",
    title = "Mailly: Open in New Tab",
    description = "Your Mailly inbox in its own tab, with the list and the reader side by side.",
    category = "Mailly",
    keywords = "mailly mail email inbox tab window",
    run = function(ctx)
      local_only(ctx)
      open_tab(argv())
    end,
  }

  rex.action{
    name = "mailly_drafts",
    title = "Mailly: Review Drafts",
    description = "The reply drafts your agents saved, to read and send or discard.",
    category = "Mailly",
    keywords = "mailly drafts review approve send agent reply",
    run = function(ctx)
      local_only(ctx)
      open_layer(ctx, "Mailly · Drafts", argv("--view", "drafts"))
    end,
  }

  rex.action{
    name = "mailly_thread",
    title = "Mailly: Open Conversation",
    description = "Show one conversation: in the Mailly pane already open, or in a new layer.",
    category = "Mailly",
    keywords = "mailly open thread conversation email",
    args = { thread_id = "string" },
    run = function(ctx, args)
      local_only(ctx)
      local id = args.thread_id
      if id == nil or id == "" then error("Mailly: give a thread_id, e.g. rex do mailly_thread thread_id=…", 0) end
      local result = rex.exec(argv("open", id), { timeout = 10 })
      if result ~= nil and result.ok then return end
      open_layer(ctx, "Mailly", argv("--thread", id))
    end,
  }

  for short, key in pairs(opts.keys or {}) do
    rex.bind(key, "mailly_" .. short)
  end
end

return M
