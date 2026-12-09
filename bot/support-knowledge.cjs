'use strict';

// Trusted public Pet Crackers facts only. Never infer live game features,
// upcoming dates, giveaways, account permissions, trades or staff decisions.
const { infoLocale, fill, ui, resolveLocale, decorateTopicBody } = require('./localized-content.cjs');

const OFFICIAL_KNOWLEDGE = [
  'Pet Crackers is an upcoming Roblox pet collecting game. The game is not yet publicly launched and no verified public Roblox game URL or launch date is available.',
  'Respect everyone. Harassment, hate speech, personal threats, scamming, suspicious links, explicit content and exposing private information are forbidden.',
  'No cheating, exploits, account trading, unapproved advertising, spam or excessive mentions. Use the appropriate channel and follow Discord and Roblox rules.',
  'Only authorized staff make moderation, appeal, recruitment, giveaway and compensation decisions; the bot never approves or promises them.',
  'For sensitive matters and account recovery, never share a password, token, two-factor code or recovery key. Open a private support ticket; do not post evidence publicly.',
  'Valid general/media community messages earn 15 XP at most once each 60 seconds. Community milestones are at levels 1, 5, 10, 25, 50, 75 and 100. In-game rewards remain planned, not confirmed.',
  'The Support Desk offers general help, player reports, giveaway proposals and claims, appeals, partnerships, bug help and team applications. Only one active private support ticket per member.',
  'Role notifications can be chosen from the welcome panel. Members can track levels with /rank and /leaderboard.',
  'The bot only lists administrator-published game codes. It does not redeem codes or grant in-game rewards.',
  'Giveaways are free. Winners are selected through the existing giveaway feature, but staff confirm eligibility and fulfillment. Never ask for passwords.',
  'Content Creator, Discord Moderator, Ingame Moderator, Helper and Game Tester applications require manual review; no automatic approval.',
  'In-game pets, hatching rates, boosts, trades, rebirth mechanics and item availability must not be presented as confirmed unless staff officially publish them.',
].join('\n');

const HANDOFF_CATEGORIES = Object.freeze([
  ['moderation', /\b(?:appeal|ban(?:ned)?|blacklist|suspend|unban|report(?:ing)? (?:a )?(?:player|user)|harass|threat|hacked|scam(?:med)?|exploiter|sperr(?:e|ung|en)|gebannt|entsperr|beschwerde|betrug|bedrohung|игрока|жалоб|блокировк|отключ|حظر|احتيال|शिकायत|बैन|banir|denunc|segnal|blokad|şikayet|yasak|lapor|通報|ブロック|停止)\b/iu],
  ['account', /\b(?:password|token|recovery|2fa|2-factor|login code|account access|forgot (?:my )?password|passwort|zugang|sicherheit|mot de passe|contraseña|senha|парол|رمز|كلمة المرور|पासवर्ड|パスワード|şifre|sandi)\b/iu],
  ['payment', /\b(?:refund|chargeback|payment|purchase dispute|paid (?:for|money)|reimburse|rückerstatt|zahlung|erstatt|paiement|rembourse|pago|reembolso|pagamento|zwrot|ödeme|возврат|دفع|भुगतान|pembayaran|返金|支払い)\b/iu],
]);
// Curated, deterministic FAQ for confirmed details; Gemini handles open-ended
// questions that need explanation and must still follow the same facts.
const FAQ_PATTERNS = Object.freeze([
  ['launch', /(?:release date|launch date|when (?:does|will|is).*?(?:release|launch|open)|game link|play (?:pet crackers|the game) now|wann.*?(?:start|release|spiel)|veröffentlich|fecha de lanzamiento|lanzamiento|date de sortie|lancement|data de lançamento|uscita|lancering|premier|ne zaman.*?çık|дата выхода|موعد الإصدار|रिलीज़|kapan rilis|リリース|公開日)/iu],
  ['levels', /(?:how (?:do i|to).*?(?:earn|gain|get).*?xp|how.*?level up|xp system|level (?:perks|roles)|wie.*?xp|xp verdienen|niveles.*?xp|comment gagner.*?xp|ganhar xp|livell|poziom.*?xp|seviye.*?xp|уровн.*?xp|مستويات|लेवल|naik level|レベル.*?xp)/iu],
  ['rules', /(?:server rules|what.*?rules|what is forbidden|regeln|verboten|normas del servidor|règles du serveur|regras do servidor|regole del server|serverregels|zasady serwera|sunucu kuralları|правила сервера|قواعد|सर्वर के नियम|aturan server|サーバールール)/iu],
  ['codes', /(?:where.*?codes|redeem codes|active codes|wo.*?codes|spielcodes|códigos|codes du jeu|codici|spelcodes|kody do gry|oyun kodları|игровые коды|الأكواد|गेम कोड|kode game|ゲームコード)/iu],
]);
function classifySupportQuestion(question) {
  if (typeof question !== 'string' || question.length > 800) return { type: 'invalid' };
  const clean=question.toLocaleLowerCase().trim();
  if (!clean) return { type:'invalid' };
  const risky=HANDOFF_CATEGORIES.find(([,pattern])=>pattern.test(clean));
  if (risky) return { type:'handoff', category:risky[0] };
  const faq=FAQ_PATTERNS.find(([,pattern])=>pattern.test(clean));
  if (faq) return { type:'faq', category:faq[0] };
  return { type:'general' };
}
function handbookReply(locale, topic) {
  const language=resolveLocale(locale);
  const target=topic==='launch' ? 'links' : topic==='levels' ? 'levels' : topic==='codes' ? 'codes' : 'rules';
  const [title, body]=infoLocale(language,target);
  const value=decorateTopicBody(target,fill(body,{},null));
  return '**' + title + '**\n\n' + (value.length > 1100 ? value.slice(0,1095) + '…' : value) + '\n\n-# Pet Crackers · Official server information';
}
function handoffReply(locale, category) {
  const lang=resolveLocale(locale);
  const note=ui(lang,'staff');
  const label={moderation:'Moderation / appeal / report',account:'Account safety',payment:'Purchase / refund'}[category] || 'Staff review';
  return '🛡️ **' + label + '**\n\n' + note +
    '\n\nOpen the **Support Desk** and choose the matching option to create a private ticket. ' +
    'If you already have one, use **My Ticket** and add the details there. ' +
    'Do not share passwords, login codes or private credentials here.';
}
module.exports={ OFFICIAL_KNOWLEDGE, FAQ_PATTERNS, classifySupportQuestion, handbookReply, handoffReply };
