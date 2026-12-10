-- Pet Crackers compact top-right profile for desktop and mobile.
-- Place as a LocalScript in StarterPlayer > StarterPlayerScripts.
-- This UI displays server-owned attributes; it NEVER decides VIP entitlement.
-- Its optional code field sends only a one-time string. The Roblox server
-- determines the sender's real Player.UserId and authorizes any link.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local folder = ReplicatedStorage:WaitForChild("PetCrackersAccountLink")
local submitCode = folder:WaitForChild("SubmitCode")
local feedback = folder:WaitForChild("Feedback")

local RED = Color3.fromRGB(228, 70, 80)
local BACK = Color3.fromRGB(22, 24, 31)
local SURFACE = Color3.fromRGB(35, 38, 48)
local TEXT = Color3.fromRGB(247, 247, 249)
local MUTED = Color3.fromRGB(165, 170, 184)
local GREEN = Color3.fromRGB(100, 219, 152)

local function make(className, parent, props)
    local object = Instance.new(className)
    for name, value in pairs(props) do object[name] = value end
    object.Parent = parent
    return object
end
local function round(gui, radius)
    make("UICorner", gui, { CornerRadius = UDim.new(0, radius) })
end

local gui = make("ScreenGui", playerGui, {
    Name = "PetCrackersProfile",
    ResetOnSpawn = false,
    IgnoreGuiInset = false,
    ZIndexBehavior = Enum.ZIndexBehavior.Sibling,
    DisplayOrder = 20,
})

local avatarButton = make("TextButton", gui, {
    Name = "OpenProfile",
    AnchorPoint = Vector2.new(1, 0),
    Position = UDim2.new(1, -14, 0, 52),
    Size = UDim2.fromOffset(52, 52),
    Text = "",
    BackgroundColor3 = SURFACE,
    AutoButtonColor = true,
})
round(avatarButton, 16)
make("UIStroke", avatarButton, { Color = RED, Thickness = 1.5, Transparency = 0.1 })

local avatar = make("ImageLabel", avatarButton, {
    Name = "RobloxAvatar",
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(4, 4),
    Size = UDim2.new(1, -8, 1, -8),
    ScaleType = Enum.ScaleType.Crop,
    Image = "rbxasset://textures/ui/GuiImagePlaceholder.png",
})
round(avatar, 13)

local avatarMarker = make("TextLabel", avatarButton, {
    BackgroundColor3 = SURFACE,
    Position = UDim2.new(1, -18, 1, -14),
    Size = UDim2.fromOffset(21, 21),
    Font = Enum.Font.GothamBold,
    Text = "•",
    TextColor3 = MUTED,
    TextSize = 17,
})
round(avatarMarker, 10)

local panel = make("Frame", gui, {
    Name = "ProfilePanel",
    AnchorPoint = Vector2.new(1, 0),
    Position = UDim2.new(1, -14, 0, 113),
    Size = UDim2.fromOffset(288, 345),
    BackgroundColor3 = BACK,
    Visible = false,
})
round(panel, 15)
make("UIStroke", panel, { Color = Color3.fromRGB(73, 78, 91), Thickness = 1 })

make("TextLabel", panel, {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(16, 12),
    Size = UDim2.new(1, -50, 0, 27),
    Text = "PET CRACKERS  /  PROFILE",
    Font = Enum.Font.GothamBold,
    TextSize = 13,
    TextColor3 = TEXT,
    TextXAlignment = Enum.TextXAlignment.Left,
})
local close = make("TextButton", panel, {
    BackgroundTransparency = 1,
    Position = UDim2.new(1, -38, 0, 9),
    Size = UDim2.fromOffset(28, 29),
    Text = "×",
    TextColor3 = MUTED,
    Font = Enum.Font.GothamBold,
    TextSize = 21,
})
make("Frame", panel, {
    BackgroundColor3 = RED,
    BorderSizePixel = 0,
    Position = UDim2.fromOffset(16, 42),
    Size = UDim2.new(1, -32, 0, 2),
})

local username = make("TextLabel", panel, {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(16, 53),
    Size = UDim2.new(1, -32, 0, 26),
    Font = Enum.Font.GothamBold,
    TextSize = 15,
    TextColor3 = TEXT,
    Text = player.DisplayName .. "  (@" .. player.Name .. ")",
    TextXAlignment = Enum.TextXAlignment.Left,
    TextTruncate = Enum.TextTruncate.AtEnd,
})
make("TextLabel", panel, {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(16, 81),
    Size = UDim2.new(1, -32, 0, 17),
    Font = Enum.Font.Gotham,
    TextSize = 11,
    TextColor3 = MUTED,
    Text = "GENERAL INFORMATION",
    TextXAlignment = Enum.TextXAlignment.Left,
})

local fields = {}
local function row(label, value, y)
    local labelGui = make("TextLabel", panel, {
        BackgroundTransparency = 1,
        Position = UDim2.fromOffset(17, y),
        Size = UDim2.new(0.52, -13, 0, 20),
        Font = Enum.Font.Gotham,
        Text = label,
        TextSize = 12,
        TextColor3 = MUTED,
        TextXAlignment = Enum.TextXAlignment.Left,
    })
    local valueGui = make("TextLabel", panel, {
        BackgroundTransparency = 1,
        Position = UDim2.new(0.52, 0, 0, y),
        Size = UDim2.new(0.48, -17, 0, 20),
        Font = Enum.Font.GothamBold,
        Text = value,
        TextSize = 12,
        TextColor3 = TEXT,
        TextXAlignment = Enum.TextXAlignment.Right,
        TextTruncate = Enum.TextTruncate.AtEnd,
    })
    return { label = labelGui, value = valueGui }
end
fields.robloxId = row("Roblox ID", tostring(player.UserId), 105)
fields.vip = row("VIP Membership", "Checking...", 131)
fields.discord = row("Discord", "Checking...", 157)
fields.mode = row("Game Mode", "Standard", 183)
fields.custom = row("Custom Modes", "Coming soon", 209)

make("Frame", panel, {
    BackgroundColor3 = Color3.fromRGB(66, 70, 82),
    BorderSizePixel = 0,
    Position = UDim2.fromOffset(16, 239),
    Size = UDim2.new(1, -32, 0, 1),
})
local codeBox = make("TextBox", panel, {
    Name = "DiscordCode",
    Position = UDim2.fromOffset(16, 250),
    Size = UDim2.new(1, -108, 0, 34),
    BackgroundColor3 = SURFACE,
    PlaceholderText = "Discord /link code",
    PlaceholderColor3 = MUTED,
    Text = "",
    ClearTextOnFocus = false,
    TextColor3 = TEXT,
    Font = Enum.Font.Gotham,
    TextSize = 12,
    TextXAlignment = Enum.TextXAlignment.Center,
})
round(codeBox, 7)
local submit = make("TextButton", panel, {
    Position = UDim2.new(1, -85, 0, 250),
    Size = UDim2.fromOffset(69, 34),
    Text = "LINK",
    BackgroundColor3 = RED,
    TextColor3 = Color3.new(1, 1, 1),
    Font = Enum.Font.GothamBold,
    TextSize = 12,
    AutoButtonColor = true,
})
round(submit, 7)

local note = make("TextLabel", panel, {
    BackgroundTransparency = 1,
    Position = UDim2.fromOffset(16, 291),
    Size = UDim2.new(1, -32, 0, 42),
    Text = "Or type /link CODE in Roblox chat.\nThe code is never shown to other players.",
    Font = Enum.Font.Gotham,
    TextSize = 11,
    TextColor3 = MUTED,
    TextWrapped = true,
    TextXAlignment = Enum.TextXAlignment.Left,
    TextYAlignment = Enum.TextYAlignment.Top,
})

local function refresh()
    local vip = player:GetAttribute("SPARKLE_IsVIP")
    local linked = player:GetAttribute("SPARKLE_DiscordLinked")
    fields.vip.value.Text = vip == nil and "Checking..." or vip and "👑 VIP" or "Not VIP"
    fields.vip.value.TextColor3 = vip and Color3.fromRGB(248, 201, 88) or MUTED
    fields.discord.value.Text = linked == nil and "Checking..." or linked and "Linked ✓" or "Not linked"
    fields.discord.value.TextColor3 = linked and GREEN or MUTED
    avatarMarker.Text = linked == nil and "•" or linked and "✓" or "•"
    avatarMarker.TextColor3 = linked and GREEN or MUTED
end
player:GetAttributeChangedSignal("SPARKLE_IsVIP"):Connect(refresh)
player:GetAttributeChangedSignal("SPARKLE_DiscordLinked"):Connect(refresh)
refresh()

task.spawn(function()
    local ok, image = pcall(Players.GetUserThumbnailAsync, Players, player.UserId,
        Enum.ThumbnailType.HeadShot, Enum.ThumbnailSize.Size150x150)
    if ok and image then avatar.Image = image end
end)

avatarButton.Activated:Connect(function() panel.Visible = not panel.Visible end)
close.Activated:Connect(function() panel.Visible = false end)

local messageEpoch = 0
local function showNotice(message, success)
    messageEpoch += 1
    local epoch = messageEpoch
    note.Text = message
    note.TextColor3 = success and GREEN or MUTED
    task.delay(6, function()
        if epoch ~= messageEpoch then return end
        note.Text = "Or type /link CODE in Roblox chat.\nYour code stays private."
        note.TextColor3 = MUTED
    end)
end
local function sendCode()
    local value = codeBox.Text:gsub("%s+", ""):upper()
    if #value ~= 20 or not value:match("^[A-F0-9]+$") then
        showNotice("Enter the 20-character code from Discord /link.", false)
        return
    end
    codeBox.Text = ""
    submitCode:FireServer(value)
    showNotice("Verifying with the Roblox server...", false)
end
submit.Activated:Connect(sendCode)
codeBox.FocusLost:Connect(function(enterPressed)
    if enterPressed then sendCode() end
end)
feedback.OnClientEvent:Connect(function(status)
    local messages = {
        LINKED = "Discord account linked! VIP will be checked.",
        LINK_FAILED = "Code expired, wrong, or already used. Try /link again in Discord.",
        RATE_LIMITED = "Please wait a moment before trying again.",
        INVALID_CODE = "Enter the 20-character code from Discord /link.",
        USE_LINK = "Use /link CODE in the game chat.",
        SETUP = "Linking is unavailable in this server. Contact staff.",
    }
    showNotice(messages[status] or "Could not verify the code.", status == "LINKED")
end)
