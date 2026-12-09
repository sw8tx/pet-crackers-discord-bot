'use strict';

// Only public, staff-authored reference copy lives here. No user messages,
// ticket subjects, evidence or private records are sent to a translator.
const { ContainerBuilder, TextDisplayBuilder, MessageFlags, ButtonBuilder, ButtonStyle,
  ActionRowBuilder, SeparatorBuilder } = require('discord.js');

const LOCALES = Object.freeze(['en','de','es','fr','pt','it','nl','pl','tr','ru','ar','hi','id','ja']);
const TOPIC_NAMES = Object.freeze(['rules','levels','boosters','creator','links','codes','giveaways','support','guide']);
const TOPIC_EMOJI = Object.freeze(['📖','⭐','💜','🎬','🔗','🎟️','🎁','🎫','🧭']);
const TOPIC_LINE_EMOJI = Object.freeze([
  ['🤝','🔒','💬','🎮','🚨','📜'], ['✨','🏆','🎁'],
  ['👑','⚡','🎁'], ['🎬','📝','⭐'], ['🔗','📱','🎮'],
  ['🎟️','⏳','🎮'], ['🎁','📅','🔐'], ['🎫','📂','🛡️'],
  ['📖','⭐','🧭'],
].map(items => Object.freeze(items)));
function decorateTopicBody(topic, body) {
  const index = TOPIC_NAMES.indexOf(topic);
  if (index < 0 || typeof body !== 'string') throw new TypeError('Unknown topic');
  const icons = TOPIC_LINE_EMOJI[index];
  // Only static official reference text, never user-supplied ticket content.
  return body.split('\n').map((line, i) => line.trim()
    ? icons[Math.min(i, icons.length - 1)] + '  ' + line : line).join('\n\n');
}
const FACTS = Object.freeze({
  en: [
    ["Server Rules","Respect everyone. No harassment, hate, threats or personal attacks.\nNo explicit content, scams, unsafe links or sharing private information.\nUse the right channels; avoid spam, excessive pings and unwanted advertising.\nNo cheating, exploits, account trading or scamming players.\nReport reproducible game bugs in {bug-reports}; report sensitive issues privately to staff.\nFollow staff instructions and Discord and Roblox community rules."],
    ["Level Perks","Earn 15 XP per eligible message in {general} and {media}, at most once per 60 seconds.\nSeven community milestones: Level 1, 5, 10, 25, 50, 75 and 100. Use /rank and /leaderboard.\nThe highest earned milestone role is awarded automatically. In-game rewards are only planned."],
    ["Booster Perks","Server boosters may request a custom role, subject to staff approval.\nFor priority review, open a ticket in {support} and mention your booster status.\nIn-game extras are planned, not currently available."],
    ["Content Creator","Create original videos, streams or helpful guides with respect for the community.\nApply using the team options in {support}. Staff review profiles and examples manually.\nApproval, game access and in-game rewards are not guaranteed."],
    ["Official Links","Official pages and social accounts will be posted after verification.\nTikTok, YouTube and the Roblox group are not connected in this panel yet.\nGame: {game}."],
    ["Game Codes","Look for team-published codes in {codes}.\nRead the reward description and expiry, when known. The bot lists codes but cannot redeem them or grant items.\nRedeem only in-game after launch."],
    ["Giveaways","Open Active Giveaways in {giveaways}, read the prize and closing time, and choose Enter Giveaway to enter or Leave to withdraw.\nAdmins manage giveaways. Members can suggest one through {support}.\nPrizes are free; never share your password."],
    ["Support Guide","Open {support} and select Support, Ingame Help or Join the Team.\nYou can have one active ticket. Upload evidence directly into the private ticket; use My Ticket to return.\nStaff review decisions. The AI helper cannot approve applications, issue rewards or reverse bans."],
    ["Server Guide","Start with the rules in {rules}, then use the welcome panel to acknowledge them.\nChoose optional announcement and platform roles in {welcome}; use My Profile to view saved XP and roles.\nFind news in {announcements}, conversations in {general}, codes in {codes}, giveaways in {giveaways} and private help in {support}."],
  ],
  de: [
    ["Serverregeln","Behandle alle respektvoll. Keine Beleidigungen, Hassrede, Drohungen oder persönlichen Angriffe.\nKeine expliziten Inhalte, Betrugsversuche, gefährlichen Links oder Weitergabe privater Daten.\nNutze die passenden Kanäle. Kein Spam, übermäßiges Pingen oder unerlaubte Werbung.\nKein Cheaten, Ausnutzen von Fehlern, Handel mit Accounts oder Betrug.\nMelde nachvollziehbare Spielfehler in {bug-reports} und sensible Probleme privat beim Team.\nBefolge die Anweisungen des Teams sowie die Regeln von Discord und Roblox."],
    ["Level-Belohnungen","Erhalte 15 XP pro berechtigter Nachricht in {general} und {media}, höchstens einmal alle 60 Sekunden.\nSieben Community-Stufen: Level 1, 5, 10, 25, 50, 75 und 100. Nutze /rank und /leaderboard.\nDie höchste erreichte Level-Rolle wird automatisch vergeben. Ingame-Belohnungen sind bisher nur geplant."],
    ["Booster-Vorteile","Server-Booster können eine eigene Rolle beantragen, wenn das Team zustimmt.\nFür eine bevorzugte Prüfung öffne ein Ticket in {support} und erwähne deinen Booster-Status.\nIngame-Extras sind geplant, aber noch nicht verfügbar."],
    ["Content Creator","Erstelle eigene Videos, Streams oder hilfreiche Guides und respektiere die Community.\nBewirb dich über die Team-Optionen in {support}. Das Team prüft Profile und Beispiele manuell.\nEine Zusage, Spielzugang oder Ingame-Belohnungen sind nicht garantiert."],
    ["Offizielle Links","Offizielle Seiten und Social-Media-Konten werden nach der Bestätigung veröffentlicht.\nTikTok, YouTube und die Roblox-Gruppe sind hier noch nicht verknüpft.\nSpiel: {game}."],
    ["Spielcodes","Suche nach Team-Codes in {codes}.\nPrüfe Belohnung und Ablaufdatum, sofern bekannt. Der Bot zeigt Codes an, löst sie aber nicht ein und vergibt keine Items.\nEinlösen ist erst im Spiel nach dem Start möglich."],
    ["Gewinnspiele","Öffne aktive Gewinnspiele in {giveaways}, prüfe Gewinn und Endzeit und wähle Enter Giveaway zum Mitmachen oder Leave zum Verlassen.\nAdministratoren verwalten Gewinnspiele. Vorschläge kannst du über {support} senden.\nGewinne sind kostenlos; gib niemals dein Passwort weiter."],
    ["Support-Hilfe","Öffne {support} und wähle Support, Ingame-Hilfe oder Team-Bewerbung.\nDu kannst ein aktives Ticket haben. Lade Belege direkt im privaten Ticket hoch und nutze My Ticket zur Rückkehr.\nDas Team trifft Entscheidungen. Die KI kann keine Bewerbungen genehmigen, Preise vergeben oder Sperren aufheben."],
    ["Server-Guide","Lies zuerst die Regeln in {rules} und bestätige sie danach im Welcome-Panel.\nWähle optionale Benachrichtigungs- und Plattformrollen in {welcome}; dein Profil zeigt XP und Rollen.\nNews: {announcements}, Chat: {general}, Codes: {codes}, Gewinnspiele: {giveaways}, private Hilfe: {support}."],
  ],
  es: [
    ["Reglas del servidor","Respeta a todos: sin acoso, odio, amenazas ni ataques personales.\nNo compartas contenido explícito, estafas, enlaces peligrosos ni información privada.\nUsa los canales adecuados; evita spam, menciones excesivas y publicidad sin permiso.\nNo se permiten trampas, exploits, venta de cuentas ni engaños.\nInforma de errores reproducibles en {bug-reports} y de asuntos sensibles al equipo en privado.\nSigue las indicaciones del equipo y las normas de Discord y Roblox."],
    ["Recompensas por nivel","Gana 15 XP por mensaje válido en {general} y {media}, como máximo una vez cada 60 segundos.\nSiete hitos: niveles 1, 5, 10, 25, 50, 75 y 100. Usa /rank y /leaderboard.\nLa función asigna automáticamente el rol más alto obtenido. Las recompensas del juego aún están previstas."],
    ["Ventajas de booster","Los boosters pueden solicitar un rol personalizado, sujeto a aprobación.\nPara solicitar prioridad, abre un ticket en {support} e indica que eres booster.\nLos extras dentro del juego aún no están disponibles."],
    ["Creador de contenido","Crea vídeos, directos o guías originales y respeta a la comunidad.\nSolicita unirte desde las opciones del equipo en {support}. El personal revisa cada solicitud.\nNo se garantizan acceso al juego ni recompensas."],
    ["Enlaces oficiales","Los enlaces verificados se publicarán cuando estén listos.\nTikTok, YouTube y el grupo Roblox aún no están conectados.\nJuego: {game}."],
    ["Códigos del juego","Consulta los códigos publicados por el equipo en {codes}.\nRevisa la recompensa y la caducidad; el bot no canjea códigos ni entrega objetos.\nPodrás canjearlos en el juego después del lanzamiento."],
    ["Sorteos","Abre los sorteos activos en {giveaways}, lee el premio y la fecha y elige Enter Giveaway o Leave.\nEl equipo los administra; puedes proponer uno mediante {support}.\nLos premios son gratuitos. Nunca compartas contraseñas."],
    ["Ayuda de soporte","En {support} elige Soporte, Ayuda en el juego o Únete al equipo.\nSe permite un ticket activo. Adjunta pruebas en el ticket privado y usa My Ticket para volver.\nLas decisiones son del personal, no de la IA."],
    ["Guía del servidor","Lee las reglas en {rules} y confírmalas desde el panel de bienvenida.\nElige roles opcionales en {welcome}; en tu perfil verás XP y roles.\nNoticias: {announcements}, chat: {general}, códigos: {codes}, sorteos: {giveaways}, ayuda: {support}."],
  ],
  fr: [
    ["Règles du serveur","Respecte tout le monde : pas de harcèlement, haine, menaces ni attaques personnelles.\nPas de contenu explicite, d'arnaques, de liens dangereux ni de données privées partagées.\nUtilise les bons salons ; évite spam, mentions excessives et publicités non autorisées.\nPas de triche, d'exploits, de vente de comptes ou d'escroquerie.\nSignale les bugs reproductibles dans {bug-reports} et les problèmes sensibles au staff en privé.\nRespecte le staff et les règles de Discord et Roblox."],
    ["Avantages des niveaux","Gagne 15 XP par message valide dans {general} et {media}, au maximum une fois toutes les 60 secondes.\nSept paliers : niveaux 1, 5, 10, 25, 50, 75 et 100. Utilise /rank et /leaderboard.\nLe rôle du palier le plus élevé est attribué automatiquement ; les récompenses en jeu restent prévues."],
    ["Avantages des boosters","Les boosters peuvent demander un rôle personnalisé, sous réserve d'accord du staff.\nOuvre un ticket dans {support} et précise ton statut pour demander une priorité.\nLes bonus en jeu ne sont pas encore disponibles."],
    ["Créateur de contenu","Crée des vidéos, lives ou guides originaux en respectant la communauté.\nPostule via les options d'équipe dans {support}. Le staff examine chaque candidature.\nAccès au jeu et récompenses ne sont pas garantis."],
    ["Liens officiels","Les liens officiels seront publiés après vérification.\nTikTok, YouTube et le groupe Roblox ne sont pas encore reliés.\nJeu : {game}."],
    ["Codes du jeu","Consulte les codes annoncés par l'équipe dans {codes}.\nVérifie le prix et la date d'expiration. Le bot n'échange pas les codes et ne donne aucun objet.\nUtilise-les dans le jeu après son lancement."],
    ["Concours","Consulte les concours dans {giveaways}, lis le prix et la date puis utilise Enter Giveaway ou Leave.\nLes admins organisent les concours ; propose tes idées via {support}.\nLes prix sont gratuits. Ne communique jamais ton mot de passe."],
    ["Aide et support","Dans {support}, choisis Support, Aide en jeu ou Rejoindre l'équipe.\nUn seul ticket actif est permis. Ajoute les preuves dans le ticket privé ; My Ticket permet de le retrouver.\nSeul le staff prend les décisions, pas l'IA."],
    ["Guide du serveur","Lis les règles dans {rules}, puis confirme-les depuis l'accueil.\nChoisis des rôles facultatifs dans {welcome} ; consulte XP et rôles dans ton profil.\nActus : {announcements}, discussion : {general}, codes : {codes}, concours : {giveaways}, aide : {support}."],
  ],
  pt: [
    ["Regras do servidor","Respeite todos: sem assédio, ódio, ameaças ou ataques pessoais.\nNão envie conteúdo explícito, golpes, links perigosos ou informações privadas.\nUse os canais corretos; evite spam, menções excessivas e anúncios não autorizados.\nSem trapaças, exploits, comércio de contas ou fraudes.\nRelate bugs reproduzíveis em {bug-reports} e assuntos sensíveis à equipe em privado.\nSiga a equipe e as regras do Discord e Roblox."],
    ["Vantagens de nível","Ganhe 15 XP por mensagem válida em {general} e {media}, no máximo uma vez a cada 60 segundos.\nSete marcos: níveis 1, 5, 10, 25, 50, 75 e 100. Use /rank e /leaderboard.\nSeu maior cargo conquistado é concedido automaticamente; recompensas no jogo ainda são planos."],
    ["Vantagens de booster","Boosters podem pedir um cargo personalizado, com aprovação da equipe.\nPara solicitar prioridade, abra um ticket em {support} e informe seu status.\nExtras no jogo ainda não estão disponíveis."],
    ["Criador de conteúdo","Crie vídeos, lives ou guias originais e respeite a comunidade.\nInscreva-se nas opções da equipe em {support}; a análise é humana.\nAprovação, acesso ao jogo e prêmios não são garantidos."],
    ["Links oficiais","Links oficiais serão publicados depois da verificação.\nTikTok, YouTube e o grupo Roblox ainda não estão vinculados.\nJogo: {game}."],
    ["Códigos do jogo","Veja os códigos da equipe em {codes}.\nConfira prêmio e validade; o bot não resgata códigos nem entrega itens.\nUse os códigos dentro do jogo após o lançamento."],
    ["Sorteios","Abra os sorteios ativos em {giveaways}, leia prêmio e prazo e escolha Enter Giveaway ou Leave.\nA equipe organiza; sugira sorteios via {support}.\nPrêmios são gratuitos. Nunca compartilhe senhas."],
    ["Suporte","Em {support}, escolha Suporte, Ajuda no jogo ou Entrar na equipe.\nÉ permitido um ticket ativo. Envie provas no canal privado; My Ticket permite voltar.\nAs decisões cabem à equipe, não à IA."],
    ["Guia do servidor","Leia as regras em {rules} e confirme no painel de boas-vindas.\nEscolha cargos opcionais em {welcome}; veja XP e cargos no perfil.\nNotícias: {announcements}, conversa: {general}, códigos: {codes}, sorteios: {giveaways}, ajuda: {support}."],
  ],
  it: [
    ["Regole del server","Rispetta tutti: niente molestie, odio, minacce o attacchi personali.\nVietati contenuti espliciti, truffe, link pericolosi e diffusione di dati privati.\nUsa i canali giusti, senza spam, menzioni eccessive o pubblicità non autorizzata.\nNiente trucchi, exploit, vendita di account o frodi.\nSegnala bug riproducibili in {bug-reports} e problemi sensibili privatamente allo staff.\nRispetta lo staff e le regole di Discord e Roblox."],
    ["Vantaggi dei livelli","Ottieni 15 XP per messaggio idoneo in {general} e {media}, al massimo ogni 60 secondi.\nSette traguardi: livelli 1, 5, 10, 25, 50, 75 e 100. Usa /rank e /leaderboard.\nIl ruolo più alto viene assegnato automaticamente; i premi nel gioco sono ancora previsti."],
    ["Vantaggi booster","I booster possono richiedere un ruolo personalizzato, previa approvazione.\nApri un ticket in {support} e indica il tuo stato booster per chiedere priorità.\nI bonus di gioco non sono ancora disponibili."],
    ["Content Creator","Crea video, dirette o guide originali e rispetta la community.\nCandidati dalle opzioni del team in {support}; lo staff valuta manualmente.\nApprovazione e premi non sono garantiti."],
    ["Link ufficiali","I link ufficiali saranno pubblicati dopo la verifica.\nTikTok, YouTube e gruppo Roblox non sono ancora collegati.\nGioco: {game}."],
    ["Codici di gioco","Consulta i codici pubblicati in {codes}.\nVerifica premi e scadenze; il bot non riscatta codici né consegna oggetti.\nUsali nel gioco dopo il lancio."],
    ["Giveaway","Apri i giveaway attivi in {giveaways}, leggi premio e scadenza, poi scegli Enter Giveaway o Leave.\nGli admin li gestiscono; puoi proporne uno in {support}.\nI premi sono gratuiti. Non condividere password."],
    ["Assistenza","In {support} scegli Supporto, Aiuto in gioco o Unisciti al team.\nUn solo ticket attivo. Carica prove nel ticket privato e torna con My Ticket.\nLe decisioni spettano allo staff, non all'IA."],
    ["Guida al server","Leggi le regole in {rules} e confermale nel pannello iniziale.\nScegli ruoli facoltativi in {welcome}; controlla XP e ruoli nel profilo.\nNotizie: {announcements}, chat: {general}, codici: {codes}, giveaway: {giveaways}, aiuto: {support}."],
  ],
  nl: [
    ["Serverregels","Behandel iedereen met respect: geen pesterijen, haat, bedreigingen of persoonlijke aanvallen.\nGeen expliciete inhoud, oplichting, gevaarlijke links of het delen van privégegevens.\nGebruik de juiste kanalen; geen spam, overdreven tags of reclame zonder toestemming.\nGeen cheats, exploits, accounthandel of fraude.\nMeld reproduceerbare bugs in {bug-reports} en gevoelige problemen privé bij het team.\nVolg het team en de regels van Discord en Roblox."],
    ["Levelvoordelen","Verdien 15 XP per geldig bericht in {general} en {media}, hoogstens eens per 60 seconden.\nZeven niveaus: 1, 5, 10, 25, 50, 75 en 100. Gebruik /rank en /leaderboard.\nJe hoogste levelrol wordt automatisch toegekend; spelbeloningen zijn nog gepland."],
    ["Boostervoordelen","Boosters kunnen na goedkeuring een eigen rol aanvragen.\nOpen een ticket in {support} en noem je boosterstatus voor prioriteit.\nExtra's in het spel zijn nog niet beschikbaar."],
    ["Contentmaker","Maak originele video's, streams of gidsen met respect voor de community.\nSolliciteer via de teamopties in {support}. Medewerkers beoordelen handmatig.\nToegang en beloningen zijn niet gegarandeerd."],
    ["Officiële links","Officiële links verschijnen na verificatie.\nTikTok, YouTube en de Roblox-groep zijn nog niet gekoppeld.\nSpel: {game}."],
    ["Spelcodes","Bekijk door het team gepubliceerde codes in {codes}.\nControleer beloning en vervaldatum; de bot verzilvert niets en geeft geen items.\nGebruik codes in het spel na de lancering."],
    ["Giveaways","Open actieve giveaways in {giveaways}, bekijk de prijs en eindtijd en kies Enter Giveaway of Leave.\nBeheerders organiseren ze; voorstellen kunnen via {support}.\nPrijzen zijn gratis; deel nooit je wachtwoord."],
    ["Support","Kies in {support} voor Support, Hulp in het spel of Het team.\nJe mag één actief ticket hebben. Voeg bewijs toe in het privéticket; ga terug met My Ticket.\nHet team neemt beslissingen, niet de AI."],
    ["Servergids","Lees de regels in {rules} en bevestig ze via het welkomstpaneel.\nKies optionele rollen in {welcome}; bekijk XP en rollen in je profiel.\nNieuws: {announcements}, chat: {general}, codes: {codes}, giveaways: {giveaways}, hulp: {support}."],
  ],
  pl: [
    ["Zasady serwera","Szanuj wszystkich: bez nękania, nienawiści, gróźb i ataków osobistych.\nZakazane są treści dla dorosłych, oszustwa, niebezpieczne linki i udostępnianie prywatnych danych.\nPisz na odpowiednich kanałach. Bez spamu, nadmiernych oznaczeń i niezatwierdzonych reklam.\nZakaz cheatów, exploitów, handlu kontami i oszukiwania graczy.\nBłędy zgłaszaj w {bug-reports}, wrażliwe problemy prywatnie administracji.\nPrzestrzegaj wskazówek zespołu oraz zasad Discorda i Roblox."],
    ["Korzyści za poziomy","Zdobywaj 15 XP za wiadomość na {general} i {media}, najwyżej raz na 60 sekund.\nSiedem progów: poziomy 1, 5, 10, 25, 50, 75 i 100. Użyj /rank oraz /leaderboard.\nNajwyższa zdobyta ranga jest przyznawana automatycznie; nagrody w grze są dopiero planowane."],
    ["Korzyści boostera","Boosterzy mogą poprosić o własną rolę za zgodą zespołu.\nOtwórz zgłoszenie w {support} i podaj status boostera w celu priorytetowej obsługi.\nDodatki w grze nie są jeszcze dostępne."],
    ["Twórca treści","Twórz własne filmy, transmisje lub poradniki i szanuj społeczność.\nZgłoś się przez opcje zespołu w {support}; administracja ocenia ręcznie.\nAkceptacja, dostęp do gry i nagrody nie są gwarantowane."],
    ["Oficjalne linki","Oficjalne linki pojawią się po weryfikacji.\nTikTok, YouTube i grupa Roblox nie są jeszcze podłączone.\nGra: {game}."],
    ["Kody do gry","Sprawdzaj kody zespołu w {codes}.\nPrzeczytaj opis nagrody i termin ważności; bot nie realizuje kodów i nie przyznaje przedmiotów.\nKody wykorzystasz w grze po premierze."],
    ["Losowania","Otwórz aktywne losowania w {giveaways}, sprawdź nagrodę i termin, potem wybierz Enter Giveaway lub Leave.\nAdministratorzy prowadzą losowania; propozycje zgłaszaj w {support}.\nNagrody są darmowe. Nigdy nie podawaj hasła."],
    ["Pomoc","W {support} wybierz Pomoc, Pomoc w grze lub Dołącz do zespołu.\nMożesz mieć jedno aktywne zgłoszenie. Dodaj dowody w prywatnym kanale i wróć przez My Ticket.\nDecyzje podejmuje personel, nie AI."],
    ["Przewodnik serwera","Przeczytaj zasady w {rules} i potwierdź je na ekranie powitalnym.\nWybierz role w {welcome}; XP i role sprawdzisz w profilu.\nWiadomości: {announcements}, rozmowy: {general}, kody: {codes}, losowania: {giveaways}, pomoc: {support}."],
  ],
  tr: [
    ["Sunucu kuralları","Herkese saygılı ol; taciz, nefret, tehdit ve kişisel saldırılar yasaktır.\nAçık içerik, dolandırıcılık, tehlikeli bağlantılar ve özel bilgi paylaşımı yasaktır.\nDoğru kanalları kullan; spam, aşırı etiketleme ve izinsiz reklam yapma.\nHile, exploit, hesap ticareti ve oyuncu dolandırma yasaktır.\nTekrarlanabilir hataları {bug-reports} kanalında, hassas konuları ekibe özel olarak bildir.\nEkip talimatlarına ve Discord ile Roblox kurallarına uy."],
    ["Seviye avantajları","{general} ve {media} kanallarındaki uygun mesajlarda 60 saniyede en fazla bir kez 15 XP kazan.\nYedi seviye: 1, 5, 10, 25, 50, 75, 100. /rank ve /leaderboard komutlarını kullan.\nKazandığın en yüksek rol otomatik atanır. Oyun içi ödüller henüz plan aşamasındadır."],
    ["Booster avantajları","Booster'lar ekip onayıyla özel rol isteyebilir.\nÖncelik istemek için {support} üzerinden bilet aç ve booster olduğunu belirt.\nOyun içi ekstralar henüz kullanılamıyor."],
    ["İçerik üreticisi","Topluluğa saygılı, özgün video, yayın veya rehber hazırla.\n{support} kanalındaki ekip seçeneklerinden başvur; başvurular elle incelenir.\nKabul, oyun erişimi ve ödüller garanti değildir."],
    ["Resmî bağlantılar","Doğrulanan bağlantılar hazır olunca paylaşılacak.\nTikTok, YouTube ve Roblox grubu henüz bağlı değil.\nOyun: {game}."],
    ["Oyun kodları","Ekip kodlarını {codes} kanalında bulabilirsin.\nÖdül ve son kullanma tarihini kontrol et; bot kodları kullanamaz veya eşya veremez.\nKodları oyunun çıkışından sonra kullan."],
    ["Çekilişler","{giveaways} kanalındaki çekilişlerde ödülü ve bitişi kontrol edip Enter Giveaway veya Leave seç.\nYöneticiler çekilişleri yönetir; önerilerini {support} üzerinden ilet.\nÖdüller ücretsizdir. Parolanı paylaşma."],
    ["Destek","{support} kanalından Destek, Oyun İçi Yardım veya Ekibe Katıl seç.\nBir etkin bilet açabilirsin. Kanıtları özel kanala yükle; My Ticket ile geri dön.\nKararları yapay zekâ değil ekip verir."],
    ["Sunucu rehberi","Önce {rules} kanalındaki kuralları oku, sonra hoş geldin panelinden onayla.\n{welcome} kanalında isteğe bağlı rolleri seç; XP ve rollerini profilinde gör.\nHaberler: {announcements}, sohbet: {general}, kodlar: {codes}, çekilişler: {giveaways}, destek: {support}."],
  ],
  ru: [
    ["Правила сервера","Уважайте других: запрещены травля, ненависть, угрозы и личные оскорбления.\nНельзя публиковать откровенный контент, мошеннические ссылки или личные данные.\nИспользуйте подходящие каналы. Без спама, лишних упоминаний и рекламы без разрешения.\nЗапрещены читы, эксплойты, торговля аккаунтами и обман игроков.\nВоспроизводимые ошибки сообщайте в {bug-reports}, конфиденциальные случаи — команде лично.\nСоблюдайте указания команды и правила Discord и Roblox."],
    ["Преимущества уровней","Получайте 15 XP за подходящее сообщение в {general} и {media}, не чаще раза в 60 секунд.\nСемь этапов: уровни 1, 5, 10, 25, 50, 75, 100. Команды /rank и /leaderboard.\nРоль максимального достигнутого уровня выдаётся автоматически; игровые награды пока запланированы."],
    ["Преимущества бустера","Бустеры могут запросить личную роль с одобрения команды.\nДля приоритетной проверки откройте тикет в {support} и укажите статус бустера.\nИгровые бонусы ещё недоступны."],
    ["Контент-мейкер","Создавайте оригинальные видео, трансляции или гайды с уважением к участникам.\nЗаявка через раздел команды в {support}, проверка вручную.\nОдобрение, доступ и награды не гарантируются."],
    ["Официальные ссылки","Проверенные ссылки появятся после подтверждения.\nTikTok, YouTube и Roblox-группа пока не подключены.\nИгра: {game}."],
    ["Игровые коды","Коды команды находятся в {codes}.\nЧитайте описание и срок действия; бот не активирует коды и не выдаёт предметы.\nИспользуйте их в игре после запуска."],
    ["Розыгрыши","Откройте розыгрыши в {giveaways}, проверьте приз и время, затем нажмите Enter Giveaway или Leave.\nАдминистраторы управляют ими; предложения в {support}.\nПризы бесплатны. Никому не сообщайте пароль."],
    ["Поддержка","В {support} выберите поддержку, помощь в игре или вступление в команду.\nРазрешён один активный тикет. Приложите доказательства в личном канале; вернитесь через My Ticket.\nРешения принимает команда, а не ИИ."],
    ["Навигация по серверу","Прочитайте правила в {rules} и подтвердите их в приветственной панели.\nВыберите дополнительные роли в {welcome}; XP и роли видны в профиле.\nНовости: {announcements}, чат: {general}, коды: {codes}, розыгрыши: {giveaways}, помощь: {support}."],
  ],
  ar: [
    ["قواعد الخادم","احترم الجميع: يُمنع التنمر والكراهية والتهديدات والإساءة الشخصية.\nيُمنع المحتوى الصريح والاحتيال والروابط الخطرة ومشاركة البيانات الخاصة.\nاستخدم القنوات المناسبة؛ دون إزعاج أو إشارات مفرطة أو إعلانات دون إذن.\nيُمنع الغش واستغلال الثغرات وتجارة الحسابات وخداع اللاعبين.\nأبلغ عن الأخطاء القابلة للتكرار في {bug-reports} والمشاكل الحساسة للفريق على الخاص.\nاتبع تعليمات الفريق وقواعد Discord وRoblox."],
    ["مزايا المستويات","احصل على 15 XP لكل رسالة مؤهلة في {general} و{media}، بحد أقصى مرة كل 60 ثانية.\nسبع مراحل: 1 و5 و10 و25 و50 و75 و100. استخدم /rank و/leaderboard.\nتُمنح أعلى رتبة مكتسبة تلقائيًا؛ مكافآت اللعبة ما زالت قيد التخطيط."],
    ["مزايا الداعمين","يمكن للداعمين طلب رتبة مخصصة بموافقة الفريق.\nللحصول على أولوية المراجعة افتح تذكرة في {support} واذكر دعمك.\nالإضافات داخل اللعبة غير متاحة بعد."],
    ["صانع المحتوى","أنشئ مقاطع وبثوثًا وأدلة أصلية تحترم المجتمع.\nقدّم عبر خيارات الفريق في {support}، والمراجعة بشرية.\nالقبول والوصول والمكافآت غير مضمونة."],
    ["الروابط الرسمية","ستُنشر الروابط الرسمية بعد التحقق منها.\nTikTok وYouTube ومجموعة Roblox غير مرتبطة بعد.\nاللعبة: {game}."],
    ["أكواد اللعبة","اعثر على الأكواد المعلنة في {codes}.\nتحقق من المكافأة والصلاحية؛ لا يستطيع البوت استرداد الأكواد أو منح العناصر.\nاستخدمها داخل اللعبة بعد إطلاقها."],
    ["الهدايا","افتح السحوبات في {giveaways} واقرأ الجائزة والموعد ثم اختر Enter Giveaway أو Leave.\nيديرها المسؤولون؛ اقترح أفكارك في {support}.\nالجوائز مجانية. لا تشارك كلمة مرورك."],
    ["الدعم","اختر الدعم أو مساعدة اللعبة أو الانضمام للفريق في {support}.\nيمكنك امتلاك تذكرة نشطة واحدة. أرفق الأدلة في القناة الخاصة وعد عبر My Ticket.\nالقرارات يتخذها الفريق وليس الذكاء الاصطناعي."],
    ["دليل الخادم","اقرأ القواعد في {rules} وأكدها من لوحة الترحيب.\nاختر أدوارًا اختيارية في {welcome}؛ ستجد XP والأدوار في ملفك.\nالأخبار: {announcements}، الدردشة: {general}، الأكواد: {codes}، السحوبات: {giveaways}، المساعدة: {support}."],
  ],
  hi: [
    ["सर्वर के नियम","सबका सम्मान करें। उत्पीड़न, नफ़रत, धमकी या निजी हमले न करें।\nअश्लील सामग्री, धोखाधड़ी, ख़तरनाक लिंक और निजी जानकारी साझा करना मना है।\nसही चैनल इस्तेमाल करें; स्पैम, बार-बार पिंग और बिना अनुमति विज्ञापन न करें।\nचीटिंग, एक्सप्लॉइट, अकाउंट ट्रेडिंग या खिलाड़ियों को ठगना मना है।\nदोहराए जा सकने वाले बग {bug-reports} में और संवेदनशील मामले स्टाफ को निजी तौर पर बताएँ।\nस्टाफ के निर्देश और Discord व Roblox के नियम मानें।"],
    ["लेवल के फ़ायदे","{general} और {media} में योग्य संदेश पर 15 XP पाएँ, अधिकतम हर 60 सेकंड में एक बार।\nसात पड़ाव: लेवल 1, 5, 10, 25, 50, 75 और 100। /rank और /leaderboard इस्तेमाल करें।\nसबसे ऊँची अर्जित भूमिका अपने आप मिलती है; गेम के इनाम अभी योजनाबद्ध हैं।"],
    ["बूस्टर के फ़ायदे","बूस्टर स्टाफ की अनुमति से अपनी भूमिका माँग सकते हैं।\nप्राथमिकता के लिए {support} में टिकट खोलें और बूस्टर स्थिति बताएँ।\nगेम के अतिरिक्त इनाम अभी उपलब्ध नहीं हैं।"],
    ["कंटेंट क्रिएटर","समुदाय का सम्मान करते हुए अपने वीडियो, लाइवस्ट्रीम या गाइड बनाएँ।\n{support} में टीम विकल्पों से आवेदन करें। स्टाफ खुद समीक्षा करेगा।\nस्वीकृति, गेम एक्सेस और इनाम की गारंटी नहीं है।"],
    ["आधिकारिक लिंक","सत्यापन के बाद आधिकारिक लिंक डाले जाएँगे।\nTikTok, YouTube और Roblox समूह अभी जुड़े नहीं हैं।\nगेम: {game}।"],
    ["गेम कोड","टीम के जारी किए कोड {codes} में देखें।\nइनाम और समाप्ति की जाँच करें; बॉट कोड रिडीम नहीं करता और आइटम नहीं देता।\nलॉन्च के बाद गेम में रिडीम करें।"],
    ["गिवअवे","{giveaways} में सक्रिय गिवअवे, इनाम और समय देखें; Enter Giveaway या Leave चुनें।\nएडमिन इन्हें चलाते हैं; सुझाव {support} में दें।\nइनाम मुफ़्त हैं। पासवर्ड कभी न दें।"],
    ["सहायता","{support} में सपोर्ट, गेम सहायता या टीम जॉइन चुनें।\nएक सक्रिय टिकट की अनुमति है। सबूत निजी टिकट में डालें और My Ticket से लौटें।\nफ़ैसले स्टाफ लेता है, AI नहीं।"],
    ["सर्वर गाइड","पहले {rules} में नियम पढ़ें और वेलकम पैनल से पुष्टि करें।\n{welcome} में वैकल्पिक भूमिकाएँ चुनें; प्रोफ़ाइल में XP और भूमिकाएँ देखें।\nसमाचार: {announcements}, चैट: {general}, कोड: {codes}, गिवअवे: {giveaways}, सहायता: {support}।"],
  ],
  id: [
    ["Aturan server","Hormati semua orang. Dilarang melecehkan, membenci, mengancam, atau menyerang secara pribadi.\nDilarang konten eksplisit, penipuan, tautan berbahaya, dan membagikan data pribadi.\nGunakan kanal yang tepat; jangan spam, terlalu banyak mention, atau beriklan tanpa izin.\nDilarang curang, memakai exploit, berdagang akun, atau menipu pemain.\nLaporkan bug yang bisa diulang di {bug-reports} dan masalah sensitif secara privat kepada staf.\nPatuhi arahan staf dan aturan Discord serta Roblox."],
    ["Keuntungan level","Dapatkan 15 XP per pesan yang memenuhi syarat di {general} dan {media}, paling banyak sekali per 60 detik.\nTujuh tingkatan: level 1, 5, 10, 25, 50, 75 dan 100. Gunakan /rank dan /leaderboard.\nRole tertinggi diberikan otomatis; hadiah dalam game masih direncanakan."],
    ["Keuntungan booster","Booster boleh meminta role khusus dengan persetujuan staf.\nBuka tiket di {support} dan sebutkan status booster untuk prioritas.\nBonus dalam game belum tersedia."],
    ["Pembuat konten","Buat video, siaran, atau panduan orisinal yang menghormati komunitas.\nDaftar lewat pilihan tim di {support}; staf meninjau secara manual.\nPersetujuan, akses game, dan hadiah tidak dijamin."],
    ["Tautan resmi","Tautan resmi akan diumumkan setelah diverifikasi.\nTikTok, YouTube, dan grup Roblox belum terhubung.\nGame: {game}."],
    ["Kode game","Temukan kode resmi tim di {codes}.\nPeriksa hadiah dan masa berlaku; bot tidak menukarkan kode atau memberi item.\nTukarkan dalam game setelah rilis."],
    ["Giveaway","Buka giveaway aktif di {giveaways}, baca hadiah dan batas waktu, lalu pilih Enter Giveaway atau Leave.\nAdmin mengelolanya; beri usul lewat {support}.\nHadiah gratis. Jangan bagikan kata sandi."],
    ["Bantuan","Di {support} pilih Bantuan, Bantuan dalam game, atau Gabung tim.\nHanya satu tiket aktif. Unggah bukti di tiket privat dan kembali lewat My Ticket.\nKeputusan ada pada staf, bukan AI."],
    ["Panduan server","Baca aturan di {rules} dan konfirmasi lewat panel sambutan.\nPilih role opsional di {welcome}; lihat XP dan role dalam profil.\nBerita: {announcements}, obrolan: {general}, kode: {codes}, giveaway: {giveaways}, bantuan: {support}."],
  ],
  ja: [
    ["サーバールール","全員を尊重してください。嫌がらせ、差別、脅迫、個人攻撃は禁止です。\n露骨な内容、詐欺、危険なリンク、個人情報の共有は禁止です。\n適切なチャンネルを使い、スパム、過剰なメンション、無許可の宣伝を控えてください。\nチート、バグ悪用、アカウント取引、他人をだます行為は禁止です。\n再現できる不具合は {bug-reports} に、機密の相談はスタッフへ非公開で報告してください。\nスタッフの指示と Discord・Roblox の規則を守ってください。"],
    ["レベル特典","{general} と {media} の対象メッセージで 15 XP を獲得。最大 60 秒に 1 回です。\n7 段階：レベル 1、5、10、25、50、75、100。/rank と /leaderboard が使えます。\n最高到達レベルのロールが自動付与されます。ゲーム内報酬は計画中です。"],
    ["ブースター特典","ブースターはスタッフの承認で専用ロールを申請できます。\n優先対応の相談は {support} にチケットを開き、ブースト状況を伝えてください。\nゲーム内特典はまだ利用できません。"],
    ["コンテンツ制作者","コミュニティを尊重したオリジナル動画、配信、ガイドを制作してください。\n{support} のチーム応募から申請できます。スタッフが審査します。\n承認、ゲームアクセス、報酬は保証されません。"],
    ["公式リンク","公式リンクは確認後に公開します。\nTikTok、YouTube、Roblox グループはまだ連携されていません。\nゲーム：{game}。"],
    ["ゲームコード","公式のコードは {codes} を確認してください。\n報酬と期限を確認してください。ボットはコードを引き換えたり、アイテムを付与したりできません。\nリリース後にゲーム内で引き換えてください。"],
    ["プレゼント企画","{giveaways} の開催中の企画で賞品と終了時間を確認し、Enter Giveaway または Leave を選択してください。\n管理者が運営します。提案は {support} へ。\n賞品は無料です。パスワードを共有しないでください。"],
    ["サポート案内","{support} でサポート、ゲーム内ヘルプ、チーム応募を選べます。\n同時に開けるチケットは 1 件。証拠は非公開チケットへ投稿し、My Ticket から戻れます。\n判断は AI ではなくスタッフが行います。"],
    ["サーバー案内","まず {rules} のルールを読み、ウェルカムパネルで確認してください。\n{welcome} で通知・端末ロールを選べます。XP とロールはプロフィールで確認できます。\nニュース：{announcements}、チャット：{general}、コード：{codes}、プレゼント：{giveaways}、ヘルプ：{support}。"],
  ],
});
const UI = Object.freeze({
  en: ['Change Language','Only you can see this page.','Game will be available soon.','Open Game','Your Profile','Role Preferences','This action is temporarily unavailable.','AI support','Please contact the human team for a decision.','More information is available in the linked channel.'],
  de: ['Sprache ändern','Nur du kannst diese Seite sehen.','Das Spiel wird bald verfügbar sein.','Spiel öffnen','Dein Profil','Rollenauswahl','Diese Aktion ist vorübergehend nicht verfügbar.','KI-Support','Für eine Entscheidung wende dich bitte an das Team.','Weitere Informationen findest du im verlinkten Kanal.'],
  es: ['Cambiar idioma','Solo tú puedes ver esta página.','El juego estará disponible pronto.','Abrir juego','Tu perfil','Preferencias de roles','Esta acción no está disponible por ahora.','Soporte IA','Contacta con el personal para una decisión.','Más información en el canal enlazado.'],
  fr: ['Changer de langue','Toi seul peux voir cette page.','Le jeu sera bientôt disponible.','Ouvrir le jeu','Ton profil','Choix des rôles','Cette action est temporairement indisponible.','Aide IA',"Contacte l'équipe pour une décision.",'Plus de détails dans le salon indiqué.'],
  pt: ['Alterar idioma','Só você pode ver esta página.','O jogo estará disponível em breve.','Abrir jogo','Seu perfil','Preferências de cargos','Esta ação está temporariamente indisponível.','Suporte IA','Fale com a equipe para uma decisão.','Mais informações no canal indicado.'],
  it: ['Cambia lingua','Solo tu puoi vedere questa pagina.','Il gioco sarà disponibile presto.','Apri gioco','Il tuo profilo','Preferenze dei ruoli','Questa azione è temporaneamente non disponibile.','Supporto IA','Contatta lo staff per una decisione.','Altre informazioni nel canale indicato.'],
  nl: ['Taal wijzigen','Alleen jij kunt deze pagina zien.','Het spel komt binnenkort beschikbaar.','Spel openen','Jouw profiel','Rollenvoorkeuren','Deze actie is tijdelijk niet beschikbaar.','AI-hulp','Neem contact op met het team voor een beslissing.','Meer informatie in het genoemde kanaal.'],
  pl: ['Zmień język','Tylko Ty widzisz tę stronę.','Gra będzie wkrótce dostępna.','Otwórz grę','Twój profil','Preferencje ról','Ta czynność jest teraz niedostępna.','Pomoc AI','Poproś zespół o decyzję.','Więcej informacji w podanym kanale.'],
  tr: ['Dili değiştir','Bu sayfayı yalnızca sen görebilirsin.','Oyun yakında erişilebilir olacak.','Oyunu aç','Profilin','Rol tercihleri','Bu işlem şu anda kullanılamıyor.','Yapay zekâ desteği','Karar için ekiple görüş.','Bağlı kanalda ayrıntılar var.'],
  ru: ['Сменить язык','Эту страницу видите только вы.','Игра скоро станет доступна.','Открыть игру','Ваш профиль','Настройка ролей','Действие временно недоступно.','Помощь ИИ','Обратитесь к команде за решением.','Подробности в указанном канале.'],
  ar: ['تغيير اللغة','هذه الصفحة مرئية لك فقط.','ستتوفر اللعبة قريبًا.','افتح اللعبة','ملفك الشخصي','تفضيلات الأدوار','هذا الإجراء غير متاح مؤقتًا.','مساعدة الذكاء الاصطناعي','تواصل مع الفريق لاتخاذ القرار.','معلومات إضافية في القناة المرتبطة.'],
  hi: ['भाषा बदलें','यह पेज केवल आपको दिखाई देता है।','गेम जल्द उपलब्ध होगा।','गेम खोलें','आपकी प्रोफ़ाइल','भूमिका प्राथमिकताएँ','यह विकल्प अभी उपलब्ध नहीं है।','AI सहायता','फ़ैसले के लिए स्टाफ से संपर्क करें।','अधिक जानकारी दिए गए चैनल में है।'],
  id: ['Ubah bahasa','Hanya Anda yang melihat halaman ini.','Game akan segera tersedia.','Buka game','Profil Anda','Preferensi role','Tindakan ini sementara tidak tersedia.','Bantuan AI','Hubungi staf untuk keputusan.','Rincian ada di kanal tertaut.'],
  ja: ['言語を変更','このページはあなただけに表示されます。','ゲームは近日公開予定です。','ゲームを開く','プロフィール','ロール設定','この操作は一時的に利用できません。','AI サポート','判断が必要な場合はスタッフに相談してください。','詳細は案内されたチャンネルで確認してください。'],
});
function resolveLocale(locale) { return LOCALES.includes(locale) ? locale : 'en'; }
function ui(locale, key) {
  const keys=['change','private','soon','game','profile','roles','unavailable','ai','staff','more'];
  const i=keys.indexOf(key);
  return i === -1 ? key : UI[resolveLocale(locale)][i];
}
function channel(channels, key) {
  const id = channels?.[key];
  return typeof id === 'string' && /^[0-9]{16,22}$/.test(id) ? '<#' + id + '>' : '**#' + key + '**';
}
function fill(body, channels, gameUrl) {
  return body.replace(/\{(rules|welcome|announcements|general|media|support|codes|giveaways|bug-reports|game)\}/g, (_, key) =>
    key === 'game' ? gameUrl ? '[Roblox](' + gameUrl + ')' : 'Coming soon' : channel(channels, key));
}
function text(value) { return new TextDisplayBuilder().setContent(value); }
function buildLocalizedInfo(topic, { channels = {}, locale = 'en', gameUrl } = {}) {
  const lang = resolveLocale(locale);
  const number=TOPIC_NAMES.indexOf(topic);
  const validGame=typeof gameUrl==='string' && /^https:\/\/www\.roblox\.com\/games\/[1-9][0-9]{0,15}$/.test(gameUrl);
  const safeGame=validGame ? gameUrl : null;
  if (topic === 'visit_game') {
    if (!safeGame) return { content: ui(lang,'soon'), flags: MessageFlags.Ephemeral,
      allowedMentions:{parse:[],repliedUser:false} };
    return { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      allowedMentions:{parse:[],repliedUser:false},
      components:[text('## 🐾 Pet Crackers').toJSON(),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
          .setURL(safeGame).setLabel(ui(lang,'game')).setEmoji({name:'🎮'})).toJSON()] };
  }
  if (number === -1) throw new RangeError('Unknown localized topic.');
  const [title, body]=FACTS[lang][number];
  const container=new ContainerBuilder().setAccentColor(0xD22A33)
    .addTextDisplayComponents(text('## ' + TOPIC_EMOJI[number] + ' ' + title))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(text(decorateTopicBody(topic, fill(body, channels, safeGame))))
    .addTextDisplayComponents(text('-# 🔒 ' + ui(lang,'private')));
  return { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: {parse:[],repliedUser:false}, components:[container.toJSON()] };
}
function infoLocale(locale,topic) {
  const i=TOPIC_NAMES.indexOf(topic);return i < 0 ? null : FACTS[resolveLocale(locale)][i];
}
module.exports={ LOCALES, TOPIC_NAMES, TOPIC_LINE_EMOJI, decorateTopicBody, resolveLocale, ui, infoLocale, fill, buildLocalizedInfo };
