-- Pet Crackers VIP -> Discord (server-side only).
-- Replace the EXISTING ServerScriptService.VIPPlayers with this script; do not run two VIP scripts.
-- No RemoteEvent, LocalScript or client payload is accepted as evidence of ownership.

local VIP_USER_IDS = {
    [7383597684] = true,
    [2004690946] = true,
    [5806237807] = true,
}

-- Configuration: use the actual VIP GAME PASS asset ID, not a developer product.
local VIP_GAMEPASS_ID = 0
local DISCORD_SYNC_URL = "" -- Example: https://your-bot.up.railway.app/roblox/vip-sync
local DISCORD_SECRET_NAME = "VIP_DISCORD_BRIDGE_KEY" -- Value lives ONLY in Roblox Experience Secrets.
local RECHECK_SECONDS = 300 -- Check online players every five minutes for refunds and expirations.

local Players = game:GetService("Players")
local MarketplaceService = game:GetService("MarketplaceService")
local HttpService = game:GetService("HttpService")
local VIP_ATTRIBUTE = "SPARKLE_IsVIP"

local checksRunning = {}
local needsCheck = {}
local lastObservedAt = {}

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

local function onPlayerAdded(player)
    scheduleCheck(player)
    task.spawn(function()
        while player.Parent == Players do
            task.wait(RECHECK_SECONDS)
            if player.Parent == Players then scheduleCheck(player) end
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
    -- A departing player is NOT a revocation. Roles persist until server confirms false.
end)
