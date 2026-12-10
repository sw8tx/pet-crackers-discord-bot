-- Pet Crackers VIP -> Discord (server-side only).
-- Replace the EXISTING ServerScriptService.VIPPlayers with this script; do not run two VIP scripts.
-- No RemoteEvent, LocalScript or client payload is accepted as evidence of ownership.

local VIP_USER_IDS = {
    [7383597684] = true,
    [2004690946] = true,
    [5806237807] = true,
}

-- Configuration: use the actual VIP GAME PASS asset ID, not a developer product.
local VIP_GAMEPASS_ID = 2117065315
local DISCORD_SYNC_URL = "https://pet-crackers-production.up.railway.app/roblox/vip-sync"
local DISCORD_SECRET_NAME = "VIP_DISCORD_BRIDGE_KEY" -- Value lives ONLY in Roblox Experience Secrets.
local RECHECK_SECONDS = 300 -- Check online players every five minutes for refunds and expirations.

local Players = game:GetService("Players")
local MarketplaceService = game:GetService("MarketplaceService")
local HttpService = game:GetService("HttpService")
local TextChatService = game:GetService("TextChatService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local VIP_ATTRIBUTE = "SPARKLE_IsVIP"

local checksRunning = {}
local needsCheck = {}
local lastObservedAt = {}
local lastChatLinkAt = {}
local linkBusy = {}
local linkQueryRevision = {}

-- Only server-to-client status and client-to-server *codes* are replicated.
-- Roblox supplies the sender Player to OnServerEvent; a client never provides
-- its own user ID, VIP ownership or Discord identity.
local linkFolder = ReplicatedStorage:FindFirstChild("PetCrackersAccountLink")
if not linkFolder then
    linkFolder = Instance.new("Folder")
    linkFolder.Name = "PetCrackersAccountLink"
    linkFolder.Parent = ReplicatedStorage
end
local function getRemote(name)
    local remote = linkFolder:FindFirstChild(name)
    if not remote then
        remote = Instance.new("RemoteEvent")
        remote.Name = name
        remote.Parent = linkFolder
    end
    assert(remote:IsA("RemoteEvent"), "Pet Crackers link remote type conflict")
    return remote
end
local submitCode = getRemote("SubmitCode")
local feedback = getRemote("Feedback")

local function notify(player, code)
    if player.Parent == Players then feedback:FireClient(player, code) end
end

local function bridgeConfigured()
    return VIP_GAMEPASS_ID > 0
        and DISCORD_SYNC_URL:match("^https://[%w%.%-]+/roblox/vip%-sync$") ~= nil
        and game.GameId > 0
end

local function newEventTime(userId)
    local now = DateTime.now().UnixTimestampMillis
    local last = lastObservedAt[userId] or 0
    if now <= last then now = last + 1 end
    lastObservedAt[userId] = now
    return now
end

local function postBridge(suffix, payload)
    if DISCORD_SYNC_URL == "" or
       DISCORD_SYNC_URL:match("^https://[%w%.%-]+/roblox/vip%-sync$") == nil then
        return nil, "SETUP"
    end
    local okSecret, secret = pcall(function() return HttpService:GetSecret(DISCORD_SECRET_NAME) end)
    if not okSecret then return nil, "SECRET" end

    local route = DISCORD_SYNC_URL:gsub("/vip%-sync$", suffix)
    local body = HttpService:JSONEncode(payload)
    local lastCode = "NETWORK"
    for attempt = 1, 3 do
        local ok, response = pcall(function()
            return HttpService:RequestAsync({
                Url = route,
                Method = "POST",
                Headers = {
                    ["content-type"] = "application/json",
                    ["x-api-key"] = secret,
                },
                Body = body,
            })
        end)
        if ok and response.Success then
            local parsedOk, result = pcall(HttpService.JSONDecode, HttpService, response.Body)
            if parsedOk and type(result) == "table" and result.ok == true then return result, nil end
            return nil, "INVALID_RESPONSE"
        end
        local status = ok and tonumber(response.StatusCode) or 0
        if status == 401 then return nil, "SECRET" end
        if status == 409 or status == 422 or status == 410 then return nil, "REJECTED" end
        if status == 429 then lastCode = "RATE_LIMITED" end
        if attempt < 3 then task.wait(2 ^ attempt) end
    end
    return nil, lastCode
end

local function refreshDiscordLink(player)
    if player.Parent ~= Players or game.GameId <= 0 then return end
    local id = player.UserId
    local revision = (linkQueryRevision[id] or 0) + 1
    linkQueryRevision[id] = revision
    local result = postBridge("/link-status", {
        userId = id,
        universeId = game.GameId,
    })
    if player.Parent == Players and revision == linkQueryRevision[id] and
        result and type(result.linked) == "boolean" then
        player:SetAttribute("SPARKLE_DiscordLinked", result.linked)
    end
end

local function publishConfirmedStatus(player, isVip, source)
    -- Only this server, after GetPassOwnershipAsync().Owned, may call this function.
    if not bridgeConfigured() or player.Parent ~= Players then return end
    local okSecret, secret = pcall(function()
        return HttpService:GetSecret(DISCORD_SECRET_NAME)
    end)
    if not okSecret then
        warn("VIP Discord bridge: required Experience Secret is not configured.")
        return
    end
    local body = HttpService:JSONEncode({
        userId = player.UserId,
        isVip = isVip,
        source = source,
        gamepassId = VIP_GAMEPASS_ID,
        universeId = game.GameId,
        observedAt = newEventTime(player.UserId),
        eventId = HttpService:GenerateGUID(false),
    })
    task.spawn(function()
        for attempt = 1, 3 do
            local success, response = pcall(function()
                return HttpService:RequestAsync({
                    Url = DISCORD_SYNC_URL,
                    Method = "POST",
                    Headers = {
                        ["content-type"] = "application/json",
                        ["x-api-key"] = secret,
                    },
                    Body = body,
                })
            end)
            if success and response.Success then return end
            -- Duplicate/stale messages are safely ignored by the bridge.
            if success and response.StatusCode == 409 then return end
            if success and response.StatusCode ~= 429 and response.StatusCode < 500 then break end
            if attempt < 3 then task.wait(2 ^ attempt) end
        end
        warn("VIP Discord bridge: status delivery failed. Will retry at the next ownership check.")
    end)
end

local function checkVip(player)
    if player.Parent ~= Players then return end
    local allowlisted = VIP_USER_IDS[player.UserId] == true
    if allowlisted then
        player:SetAttribute(VIP_ATTRIBUTE, true)
        player:SetAttribute("SPARKLE_VIPSource", "allowlist")
        publishConfirmedStatus(player, true, "allowlist")
        return
    end
    if VIP_GAMEPASS_ID <= 0 then
        -- Do not issue false revocations while game pass configuration is missing.
        player:SetAttribute(VIP_ATTRIBUTE, false)
        player:SetAttribute("SPARKLE_VIPSource", "none")
        return
    end
    for attempt = 1, 3 do
        -- This is authoritative server-side purchased ownership, excluding free trials.
        local success, pass = pcall(function()
            return MarketplaceService:GetPassOwnershipAsync(player.UserId, VIP_GAMEPASS_ID)
        end)
        if success and type(pass) == "table" and type(pass.Owned) == "boolean" then
            if player.Parent ~= Players then return end
            local owned = pass.Owned
            local source = owned and "gamepass" or "none"
            player:SetAttribute(VIP_ATTRIBUTE, owned)
            player:SetAttribute("SPARKLE_VIPSource", source)
            publishConfirmedStatus(player, owned, source)
            return
        end
        if attempt < 3 then task.wait(2 ^ attempt) end
    end
    -- An API outage is not proof of revocation: keep saved/observed state unchanged.
    warn("VIP Game Pass ownership could not be verified; no Discord revocation sent.")
end

local function scheduleCheck(player)
    local id = player.UserId
    needsCheck[id] = true
    if checksRunning[id] then return end
    checksRunning[id] = true
    task.spawn(function()
        while needsCheck[id] and player.Parent == Players do
            needsCheck[id] = false
            checkVip(player)
        end
        checksRunning[id] = nil
    end)
end

-- Register a native Roblox chat command. Roblox intercepts /link before it
-- becomes an ordinary public message. The server sees the actual TextSource
-- identity; it never trusts an arbitrary client-supplied userId.
local function submitLinkForPlayer(player, value)
    if player.Parent ~= Players then return end
    if type(value) ~= "string" then notify(player, "INVALID_CODE"); return end
    local code = value:upper()
    if #code ~= 20 or code:match("^[A-F0-9]+$") == nil then
        notify(player, "INVALID_CODE")
        return
    end
    local userId = player.UserId
    local now = os.clock()
    if linkBusy[userId] or (lastChatLinkAt[userId] and now - lastChatLinkAt[userId] < 3) then
        notify(player, "RATE_LIMITED")
        return
    end
    lastChatLinkAt[userId] = now
    linkBusy[userId] = true
    task.spawn(function()
        local result, reason = postBridge("/account-link", {
            userId = player.UserId,
            username = player.Name,
            universeId = game.GameId,
            code = code,
            observedAt = DateTime.now().UnixTimestampMillis,
            eventId = HttpService:GenerateGUID(false),
        })
        if result and result.linked == true then
            if player.Parent == Players then
                linkQueryRevision[userId] = (linkQueryRevision[userId] or 0) + 1
                player:SetAttribute("SPARKLE_DiscordLinked", true)
                notify(player, "LINKED")
                -- The link event is NOT VIP proof. A fresh server-side pass
                -- ownership check sends a separate authenticated VIP event.
                scheduleCheck(player)
            end
        else
            if reason == "SETUP" or reason == "SECRET" then
                notify(player, "SETUP")
            elseif reason == "RATE_LIMITED" then
                notify(player, "RATE_LIMITED")
            else
                notify(player, "LINK_FAILED")
            end
        end
        linkBusy[userId] = nil
    end)
end

local chatCommand = TextChatService:FindFirstChild("PetCrackersLinkCommand")
if not chatCommand then
    chatCommand = Instance.new("TextChatCommand")
    chatCommand.Name = "PetCrackersLinkCommand"
    chatCommand.PrimaryAlias = "/link"
    chatCommand.AutocompleteVisible = true
    chatCommand.Parent = TextChatService
end
assert(chatCommand:IsA("TextChatCommand") and chatCommand.PrimaryAlias == "/link",
    "Pet Crackers /link TextChatCommand conflict")
chatCommand.Enabled = true
-- DeliverMessage exists on newer versions; when false, no other player can
-- see the code. TextChatCommand normally sinks a matched command already.
pcall(function() chatCommand.DeliverMessage = false end)
chatCommand.Triggered:Connect(function(textSource, unfilteredText)
    if not textSource or type(unfilteredText) ~= "string" then return end
    local player = Players:GetPlayerByUserId(textSource.UserId)
    if not player then return end
    local code = unfilteredText:match("^/[Ll][Ii][Nn][Kk]%s+([A-Za-z0-9_-]+)%s*$")
    if not code then notify(player, "USE_LINK"); return end
    submitLinkForPlayer(player, code)
end)

-- Mobile accessibility: the profile UI can send ONLY the one-time code.
-- OnServerEvent itself provides the authenticated Roblox Player.
submitCode.OnServerEvent:Connect(function(player, code)
    submitLinkForPlayer(player, code)
end)

local function onPlayerAdded(player)
    player:SetAttribute("SPARKLE_DiscordLinked", nil) -- Unknown until a server query succeeds.
    scheduleCheck(player)
    task.spawn(function()
        refreshDiscordLink(player)
    end)
    task.spawn(function()
        while player.Parent == Players do
            task.wait(RECHECK_SECONDS)
            if player.Parent == Players then
                scheduleCheck(player)
                refreshDiscordLink(player)
            end
        end
    end)
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in ipairs(Players:GetPlayers()) do onPlayerAdded(player) end

MarketplaceService.PromptGamePassPurchaseFinished:Connect(function(player, gamePassId, wasPurchased)
    if VIP_GAMEPASS_ID > 0 and gamePassId == VIP_GAMEPASS_ID and wasPurchased == true then
        -- Prompt result is NOT ownership evidence. Fetch server-side permanent Owned.
        scheduleCheck(player)
    end
end)

Players.PlayerRemoving:Connect(function(player)
    needsCheck[player.UserId] = nil
    linkBusy[player.UserId] = nil
    linkQueryRevision[player.UserId] = nil
    lastChatLinkAt[player.UserId] = nil
    -- A departing player is NOT a revocation. Roles persist until server confirms false.
end)
