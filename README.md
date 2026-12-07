# Pet Crackers Discord Bot

Status: **🐾 Playing Pet Crackers**

Dieses neue Projekt verbindet den Bot mit einem automatischen Updater. Der Discord-Token wird einmal auf deinem Windows-PC hinterlegt und bleibt bei Code-Updates erhalten. Für Updates ist kein GitHub-Token erforderlich.

## Automatisches Server-Layout

Die Version `2026.12.07.2` richtet beim nächsten automatischen Bot-Start zwölf Kanäle in vier Kategorien ein. Eine bereits eingerichtete Installation benötigt dafür keinen erneuten Download und keine erneute Token-Eingabe.

| Kategorie | Kanäle |
| --- | --- |
| Start Here | 👋・welcome · 📜・rules · 📢・announcements · 🛠️・updates |
| Pet Crackers | 🎁・giveaways · 🎟️・codes · 💡・suggestions |
| Community | 💬・general · 📸・media · 🔊・hangout (Sprache) |
| Support | 🐛・bug-reports · 🎫・support |

Neue Informationskanäle werden für normale Mitglieder schreibgeschützt angelegt. Passende vorhandene öffentliche Kanäle werden weiterverwendet; ihre Nachrichten und Berechtigungen bleiben erhalten. Die Kanaleinrichtung selbst postet keine Nachrichten; die Community- und Bug-Report-Panels werden anschließend separat eingerichtet. `support` bleibt öffentlich und enthält zusätzlich das Bewerbungs-Panel. Eingereichte Bug Reports sowie Tester- und Creator-Bewerbungen erhalten jeweils private Kanäle.

Bei der ersten Einrichtung bindet sich der Bot an seinen einzigen aktuellen Server. Bei mehreren Servern oder nicht eindeutig zuordenbaren beziehungsweise privaten vorhandenen Kanälen wartet die Einrichtung, statt einen Server oder Zugriff zu erraten. Der Bot braucht die Rechte **Kanäle verwalten**, **Kanäle sehen**, **Nachrichtenverlauf lesen** und **Nachrichten senden**, damit er die vorgesehenen Berechtigungen für neue Kanäle anlegen kann. Bei fehlenden Rechten oder vorübergehenden Verbindungsfehlern versucht er die Einrichtung nach einer Minute erneut.

Der Fortschritt liegt in `%LOCALAPPDATA%\PetCrackersBot\server-layout.json`, das Ergebnis in `server-layout-status.json`. Nach erfolgreicher Einrichtung wird das Layout bei weiteren Starts nicht erneut angewendet. So bleiben spätere manuelle Änderungen erhalten. Der Bot bleibt auch dann online, wenn die Kanaleinrichtung auf fehlende Berechtigungen wartet.

## Automatischer Emoji-Import

Ab Version `2026.12.07.3` fügt der Bot die 25 erstellten Pet-Crackers-Icons automatisch als Server-Emojis hinzu. Eine bereits eingerichtete Installation erhält die Funktion über den Updater; ein erneuter Download oder eine erneute Token-Eingabe ist dafür nicht nötig.

Die Namen sind `pc_paw`, `pc_star`, `pc_heart`, `pc_gift`, `pc_gem`, `pc_coin`, `pc_crown`, `pc_trophy`, `pc_shield`, `pc_potion`, `pc_boost`, `pc_luck`, `pc_sparkles`, `pc_ticket`, `pc_key`, `pc_lock`, `pc_bell`, `pc_book`, `pc_scroll`, `pc_mail`, `pc_chat`, `pc_check`, `pc_alert`, `pc_refresh` und `pc_cracker`.

Die Upload-Dateien sind transparente WebP-Bilder mit 128 × 128 Pixeln. Der Bot prüft die Dateigrößen und Prüfsummen, bevor er sie nacheinander importiert. Er speichert jeden erfolgreichen Schritt und gleicht nach einer Unterbrechung zuerst den Serverbestand ab. Ein abgeschlossener Import läuft bei weiteren Starts nicht erneut.

Der Bot braucht die Discord-Berechtigung **Ausdrücke erstellen / Create Expressions** sowie genügend freie Plätze für statische Emojis. Vorhandene fremde Emojis werden nicht ersetzt oder gelöscht. Fehlen Rechte oder Plätze, bleibt der Bot online und versucht den Import später erneut. Discord kann bei mehreren Uploads Wartezeiten vorgeben.

Fortschritt und Ergebnis stehen lokal in `%LOCALAPPDATA%\PetCrackersBot\emoji-import.json` und `emoji-import-status.json`. Die Bilder stammen aus dem festen Projektpfad; der Discord-Token wird dabei nicht an GitHub gesendet.

## Sieben Level-Rollen

Mit dem überarbeiteten Community-Panel legt der Bot im bereits zugeordneten Server sieben Level-Rollen an:

| Rolle | Farbe neuer Rollen |
| --- | --- |
| Level 1 | Mint |
| Level 5 | Cyan |
| Level 10 | Blau |
| Level 25 | Violett |
| Level 50 | Flieder |
| Level 75 | Gold |
| Level 100 | Rosé |

Der Bot benötigt dafür **Rollen verwalten / Manage Roles**. Neue Rollen haben keine zusätzlichen Berechtigungen und werden nicht als eigene Gruppen in der Mitgliederliste angezeigt. Vorhandene eindeutige, nicht verwaltete Rollen mit exakt passendem Namen und ohne zusätzliche Berechtigungen werden unverändert weiterverwendet. Mehrdeutige oder ungeeignete Rollen werden nicht überschrieben.

Die Einrichtung speichert die Rollen-IDs in `%LOCALAPPDATA%\PetCrackersBot\level-roles.json`; das Ergebnis steht in `level-roles-status.json`. Nach einer Unterbrechung wird zuerst der aktuelle Rollenbestand abgefragt. Ein abgeschlossener Durchlauf respektiert spätere manuelle Änderungen. Neue Rollen werden vom höchsten zum niedrigsten Level angelegt, ohne vorhandene Rollen aktiv umzusortieren.

Alle sieben Stufen erscheinen im Button **Level Perks**. Ab Version `2026.12.07.12` vergibt das separate Leveling-Modul XP und weist die höchste erreichte Meilenstein-Rolle automatisch zu; Details stehen unter **Community-Erweiterungen**.

## Interaktives Community-Panel

Ab Version `2026.12.07.4` richtet der Bot im bereits zugeordneten Kanal **📜・rules** ein englisches Welcome-/Rules-Panel mit echten Discord Components V2 ein. Die Version `2026.12.07.7` ergänzt die sieben Level-Rollen. Auf Wunsch verwendet `2026.12.07.8` für die öffentliche Hauptnachricht wieder das ursprüngliche transparente Rules-Banner mit Buch und Pfote und entfernt den Kartenhintergrund samt violetter Seitenlinie. Oben stehen **Welcome to Pet Crackers** und rechts **Visit Game**. Darunter folgen das Banner, ein kurzer Hinweis zum bevorstehenden Spielstart, übersichtliche Gruppen mit anklickbaren Kanalverweisen und zwei Reihen mit den sieben Info-Buttons. Die sieben Info-Seiten behalten ihre eigenen neuen Mini-Banner.

| Button | Inhalt |
| --- | --- |
| Visit Game | Antwortet genau mit `Game will be available soon.` |
| Server Rules | Respekt, sichere Inhalte, passende Kanäle, Fairplay, Meldungen und Teamregeln. |
| Level Perks | Sieben Stufen: 1, 5, 10, 25, 50, 75 und 100, mit passenden Rollenfarben und geplanten späteren Belohnungen. |
| Booster Perks | Custom Role auf Anfrage, Priority Support beim Start des Ticketsystems und geplante kosmetische Spielbelohnungen. |
| Content Creator | Private Bewerbung über **Apply as Creator** im Support-Kanal, mit Profilen, Beispielen und Content-Plänen. |
| Links | TikTok, YouTube und Roblox Group stehen auf `Placeholder`; Game auf `Coming soon`. |
| Codes | Verweist auf den vorhandenen Codes-Kanal; noch keine aktiven Spielcodes. |
| Giveaways | Kurze Anleitung zur Teilnahme und zur Abstimmung eigener Giveaways mit dem Team. |

Button-Antworten sind nur für die klickende Person sichtbar. Der Bot nutzt die importierten Pet-Crackers-Icons, sobald sie verfügbar sind; bis dahin passende Unicode-Emojis. Der Standard-Intent `GuildExpressions` hält den Emoji-Bestand aktuell, auch wenn Icons später gelöscht oder umbenannt werden. Dafür ist kein zusätzlicher Schalter im Developer Portal nötig. Das Panel wird bei Änderungen in derselben Nachricht aktualisiert und bei einem Neustart nicht erneut gepostet. Die Buttons funktionieren auch nach einem Neustart weiter.

Das Panel erklärt die sieben Level-Rollen und das aktive XP-System. Spielbelohnungen bleiben als geplant gekennzeichnet; der Bot verteilt keine In-game-Items. Private Bug Reports sowie Tester- und Creator-Bewerbungen sind implementiert. Allgemeine Support- und Account-Tickets sowie automatisch veranstaltete Giveaways bleiben separate spätere Funktionen.

Der Bot benötigt im Regelkanal **Kanal ansehen**, **Nachrichten senden** und **Nachrichtenverlauf lesen**. Er speichert die zugeordnete Server-, Kanal- und Nachrichten-ID in `%LOCALAPPDATA%\PetCrackersBot\community-panel.json`; das Ergebnis steht in `community-panel-status.json`. Ein gültig gespeicherter öffentlicher Regelkanal kann bereits verwendet werden, während andere Kanäle noch auf ihre Einrichtung warten. Ohne gespeicherte Regelkanal-ID oder bei fehlenden Rechten wartet das Panel weiter.

Für diese ausdrücklich angeforderte Überarbeitung darf der Bot ein gelöschtes älteres Panel einmal wiederherstellen. Dafür muss Discord eindeutig bestätigen, dass die alte Nachricht nicht mehr existiert. Vor dem Senden gleicht der Bot den Verlauf ab; eine bereits vorhandene eigene Panel-Nachricht wird weiterverwendet. Verbindungsfehler, fehlende Rechte oder ein unvollständiger Verlauf lösen keine Ersatznachricht aus. Nach erfolgreicher Anwendung dieser Überarbeitung werden spätere manuelle Löschungen respektiert.

Die Version `2026.12.07.9` enthält den anschließend ausdrücklich gewünschten erneuten Zustellauftrag für das korrigierte Panel. Ein gelöschtes Panel der vorherigen Version darf nach den genannten Prüfungen einmal neu gesendet werden, auch wenn der frühere Wiederherstellungsauftrag bereits abgeschlossen war. Ein vorhandenes eigenes Panel wird direkt aktualisiert. Der neue Auftrag wird dauerhaft als erledigt gespeichert und erzeugt keine wiederkehrenden Nachrichten.

Das aktuell verwendete Hauptbanner liegt unter `assets/panels/community-v1/banner.webp` ([Designvorgaben](assets/panels/community-v1/README.md)). Die sieben Info-Seiten verwenden die Bilder aus `assets/panels/community-v2/` ([Designvorgaben und Exportdaten](assets/panels/community-v2/README.md)). Alle bereits veröffentlichten Bilder bleiben unverändert erhalten.

## Private Bug Reports mit Datei-Upload

Ab Version `2026.12.07.10` veröffentlicht der Bot ein englisches **Bug Reports**-Panel im bereits gespeicherten Kanal **🐛・bug-reports**. Es verwendet das transparente Bugs-Buch mit Pet-Crackers-Schriftzug und steht ohne gefüllten Kartenhintergrund direkt im Chat. Vorhandene eigene Panels werden aktualisiert; Neustarts erzeugen keine weiteren Kopien.

**Report a Bug** öffnet ein echtes Discord-Pop-up mit kurzem Titel, Fehlerbeschreibung, Schritten zum Nachstellen, optionalem erwarteten Ergebnis und einem optionalen Dateifeld. Es sind bis zu **drei Dateien mit zusammen höchstens 8 MiB** erlaubt. Die Prüfung erfolgt vor der Erstellung des privaten Channels. Erfolgreich eingereichte Anhänge werden als tatsächliche Dateien in die Report-Nachricht übernommen, damit der Report nicht auf die kurzlebigen Upload-Links des Formulars angewiesen ist.

Nach dem Absenden erstellt der Bot einen privaten Textkanal in einer eigenen privaten Kategorie **Bug Reports**. Sichtbar ist er für die meldende Person, den Bot und Serveradministratoren. Ohne ausdrücklich konfigurierte Team-Rolle bekommen andere Mitglieder oder Rollen keinen zusätzlichen Zugang. **My Report** führt zum eigenen offenen Report; **Reporting Tips** zeigt Hinweise nur der klickenden Person. Pro Mitglied ist ein Report gleichzeitig offen. **Visit Game** antwortet weiterhin mit `Game will be available soon.`

Die meldende Person oder ein Serveradministrator kann **Close Report** verwenden. Der Kanal bleibt als schreibgeschütztes Archiv erhalten; es werden keine Nachrichten oder Dateien gelöscht. Danach kann die Person eine neue Fehlermeldung öffnen. Nach einem Neustart setzt der Bot gespeicherte Vorgänge fort und gleicht unklare Antworten mit Discord ab, bevor er weitere Kanäle oder Nachrichten anlegt.

Der Bot braucht **Kanäle verwalten**, **Rollen verwalten** (zum Bearbeiten der Kanalberechtigungen), **Kanal ansehen**, **Nachrichten senden**, **Nachrichtenverlauf lesen** und **Dateien anhängen**. Außerdem prüft er die Rechte **Öffentliche Threads erstellen**, **Private Threads erstellen** und **Nachrichten in Threads senden**, um diese für Report-Mitglieder ausdrücklich sperren zu können. Bei fehlenden Rechten wartet die Einrichtung, während der Bot online bleibt. Ein allgemeines Support-Formular bleibt von diesem Bug-Report-Formular getrennt und ist weiterhin offen für die spätere Vorgabe des Nutzers.

Die Daten liegen außerhalb der wechselnden Bot-Versionen in `%LOCALAPPDATA%\PetCrackersBot`: `bug-reports.json`, `bug-reports-status.json` sowie einzelne Report-Datensätze unter `bug-reports/reports/`. Dateien für noch nicht abgeschlossene Uploads liegen vorübergehend unter `bug-reports/files/`. Diese privaten Laufzeitdaten gehören nicht in GitHub oder ein öffentliches Versionspaket. Das Banner liegt unter `assets/panels/bug-reports-v1/banner.webp` ([Design- und Exportdaten](assets/panels/bug-reports-v1/README.md)).

### Erweiterte Bearbeitung und Ticket-Protokoll

Mit Version `2026.12.07.11` erhalten neue und bereits gespeicherte Bug Reports eine Übersicht mit Status, zuständiger Person und der letzten Rückfrage oder Ergänzung. Das öffentliche Panel behält sein transparentes Bugs-Banner. Bestehende eigene Ticket-Nachrichten werden nach dem Update aktualisiert.

| Aktion | Wer darf sie verwenden? | Ergebnis |
| --- | --- | --- |
| **Claim Report / Release Claim** | Serveradministratoren | Eine Person übernimmt die Bearbeitung und kann ihre eigene Übernahme wieder freigeben. Ein anderer Administrator übernimmt ein bereits beanspruchtes Ticket nicht versehentlich. |
| **Request Info** | Serveradministratoren | Ein Pop-up erfasst eine Rückfrage. Sie erscheint im Ticket; der Status wechselt zu **Waiting on You**. |
| **Add Details** | Meldende Person und Serveradministratoren | Ein Pop-up ergänzt bis zu 1.000 Zeichen. Eine Antwort der meldenden Person nimmt das Ticket wieder in die Bearbeitung. |
| **Download Report** | Meldende Person und Serveradministratoren | Erstellt eine private HTML-Datei mit vollständigem Formular, ursprünglicher Anhangsliste und den über die Ticket-Buttons gespeicherten Aktionen und Antworten. |
| **Close Report** | Meldende Person und Serveradministratoren | Schließt den Report und erhält den privaten Verlauf sowie die Dateien. |
| **Reopen Report** | Meldende Person und Serveradministratoren | Öffnet denselben Kanal wieder, sofern die meldende Person kein anderes aktives Ticket hat. |

Der Status zeigt **Open**, **In Review**, **Waiting on You** oder **Closed**. Die ursprüngliche Meldung bleibt vollständig gespeichert; lange Inhalte werden in der Discord-Übersicht kompakt angezeigt und stehen vollständig im Download. Die Buttons und die Bearbeitungsdaten bleiben nach einem Neustart verfügbar. Unterbrochene Aktualisierungen werden anhand des gespeicherten Zustands fortgesetzt.

Das HTML-Protokoll funktioniert ohne externe Bilder, Skripte oder Dienste und lässt sich auch auf dem Handy öffnen. Es enthält keine temporären Upload-Links. Die eigentlichen Anhänge bleiben im privaten Discord-Ticket; ein Link im Protokoll führt dorthin. **Frei in den Channel geschriebene Chat-Nachrichten sind nicht Bestandteil dieses Exports.** Rückfragen und Antworten über **Request Info** und **Add Details** werden dagegen im Protokoll erfasst. Dafür ist kein zusätzlicher privilegierter Intent und kein neuer Schalter im Developer Portal notwendig.

Die Erweiterung verwendet den vorhandenen Token und denselben automatischen Updater. Sie setzt bestehende Report-Daten nicht zurück und eröffnet kein zusätzliches allgemeines Support-, Account- oder Creator-Ticketsystem.

## Community-Erweiterungen

Version `2026.12.07.12` ergänzt vier angeforderte Funktionen in den bereits gespeicherten Kanälen. Die Texte und Discord-Komponenten sind auf Englisch. Ein Update benötigt weder eine neue Token-Eingabe noch eine neue ZIP. Der installierte Updater übernimmt die Veröffentlichung beim nächsten erfolgreichen Abruf und startet den Bot neu; eine Veröffentlichung allein bestätigt den Zustand des Windows-Prozesses nicht.

### Tester- und Creator-Bewerbungen

Im vorhandenen **support**-Kanal erscheint ein flaches Panel mit **Apply for Tester**, **Apply as Creator** und **My Applications**. Die beiden Bewerbungsbuttons öffnen native Discord-Formulare. Die Antworten werden in einem privaten Kanal der Kategorie **Applications** abgelegt, sichtbar für die bewerbende Person, den Bot und Serveradministratoren. Pro Person und Bewerbungstyp ist eine Bewerbung gleichzeitig offen.

Administratoren können Bewerbungen annehmen oder mit einer im Formular angegebenen Begründung ablehnen. Bei Annahme vergibt der Bot die zugehörige **Tester**- oder **Content Creator**-Rolle; neue Rollen haben keine zusätzlichen Berechtigungen. Geeignete eindeutige bestehende Rollen werden unverändert verwendet. Die Entscheidung bleibt mit der Bewerbung erhalten, abgeschlossene Kanäle werden schreibgeschützt. **My Applications** führt zur jeweils letzten eigenen Bewerbung pro Typ zurück; ältere private Kanäle bleiben erhalten. Die Rollen allein vergeben noch keinen Zugang zu einem Roblox-Test und keine Spielbelohnungen.

Der Bot benötigt zum Erstellen privater Kanäle und ihrer Überschreibungen **Kanäle verwalten** und **Rollen verwalten**. Für eine Rollenvergabe muss seine eigene höchste Rolle über der Zielrolle stehen. Er verändert die allgemeine Rollenhierarchie nicht und übernimmt keine Rolle mit Zusatzberechtigungen oder mehrdeutigem Namen. Gelöschte gespeicherte Rollen oder Panels werden nicht automatisch neu erstellt.

### XP und automatische Level-Rollen

Menschliche Nachrichten in den gespeicherten Kanälen **general** und **media** bringen **15 XP**, höchstens einmal je **60 Sekunden**. Bots, Webhooks, Systemnachrichten, alte Nachrichten und erneut zugestellte Events zählen nicht. Der Bot liest für die Vergabe nur Nachrichten-Metadaten. **GuildMessages** ist der zusätzlich verwendete Standard-Intent; privilegierte Message-Content- oder Guild-Members-Intents sind nicht erforderlich.

Die Gesamt-XP für Level `L` betragen `100 × L²`; bei Level 100 endet der Fortschritt. **/rank** zeigt den eigenen Fortschritt, **/rank member:@Person** den Rang einer ausgewählten Person und **/leaderboard** die zehn höchsten XP-Stände. Die Antworten sind privat. Registriert werden nur diese beiden Befehle auf dem zugeordneten Server; andere Befehle werden nicht überschrieben.

Bei Level **1, 5, 10, 25, 50, 75 und 100** erhält das Mitglied die höchste verdiente Meilenstein-Rolle. Niedrigere Rollen entfernt der Bot nur dann, wenn er sie selbst vergeben und dauerhaft als solche gespeichert hat. Manuell vorhandene Rollen und andere Rollen bleiben erhalten. XP, Cooldown, Event-ID und ausstehende Rollen-Aktionen liegen außerhalb der wechselnden Code-Versionen in `leveling.json`; unterbrochene Rollen-Aktionen werden regelmäßig erneut geprüft. Discord-XP und Spiel-Fortschritt sind getrennt.

### Vorschläge und Abstimmungen

Im gespeicherten **suggestions**-Kanal erscheint ein Panel mit **Submit Suggestion**, **My Suggestions** und **How It Works**. Ein Formular sammelt Titel, Idee und optional den Nutzen. Vor dem Absenden wird erklärt, dass die Idee öffentlich gepostet wird. Jede Idee erhält eine eigene Karte mit **Upvote**, **Downvote** und Status.

Pro Mitglied zählt eine Stimme: erneutes Klicken nimmt sie zurück, die andere Schaltfläche wechselt die Richtung. Administratoren setzen **Under Review**, **Planned**, **Added** oder **Declined**; bei den beiden abgeschlossenen Status sind Stimmen deaktiviert. Zwischen eigenen Einreichungen liegen mindestens zehn Minuten, gleichzeitig sind höchstens drei noch nicht abgeschlossene Ideen erlaubt. **My Suggestions** zeigt die eigenen letzten Vorschläge mit Status und Links.

### Dauerhafte Daten und Wiederherstellung

Die neuen Module verwenden `community-core.cjs` für begrenzte, atomare lokale Datenzugriffe sowie die Prüfung gespeicherter Server-, Kanal- und Nachrichtenbindungen. `applications-panel.json` und `suggestions-panel.json` speichern die öffentlichen Panels; `applications.json` und `suggestions.json` sowie ihre Unterordner speichern Formulare und Vorgänge. Statusdateien enthalten nur technische Ergebnisse, keine privaten Bewerbungstexte.

Formulare sind an Person, Server, Ausgangsnachricht und Ablaufzeit gebunden. Änderungen werden vor der Darstellung gespeichert. Bei verlorenen Discord-Antworten gleicht der Bot den tatsächlichen Zustand ab; unklare Ergebnisse dürfen keine zweite Bewerbung, keinen zweiten Vorschlag oder doppelte Panels erzeugen. Fremde Nachrichten, ungültige Daten und manuell gelöschte abgeschlossene Panels werden nicht ersetzt. Neue Funktionen blockieren weder die Discord-Anmeldung noch das Ready-Signal an den Updater.

## Einmal starten

1. [Aktuelle ZIP herunterladen](https://github.com/sw8tx/pet-crackers-discord-bot/archive/refs/heads/main.zip) und vollständig entpacken.
2. **START-WINDOWS.bat** ausführen. Node.js ab 22.12 einschließlich npm muss installiert sein.
3. Ein bereits gespeicherter Token wird übernommen, wenn die alte `.token.dpapi` im gleichen Ordner liegt oder eine eindeutig zuordenbare laufende Vorgängerversion gefunden wird. Andernfalls den offiziellen Discord-Bot-Token einmal verdeckt eingeben.

Die Einrichtung kopiert den Launcher in einen festen Ordner, startet ihn im Hintergrund und legt einen Autostart für dein Windows-Konto an. VS Code und das ursprüngliche Terminal müssen danach nicht geöffnet bleiben. Das Programm startet nach deiner Windows-Anmeldung wieder. Der PC muss eingeschaltet, wach und mit dem Internet verbunden sein.

Die vorhandene Discord-App muss bereits auf dem gewünschten Server installiert sein. Dieses Programm erzeugt keine neue Discord-App und fügt sich nicht selbst einem Server hinzu.

## Danach: Änderungen hier beauftragen

Änderungen werden in diesem Repository veröffentlicht. Der laufende Updater prüft ungefähr alle drei Minuten auf eine neue Version. Download und Vorbereitung erfolgen, während die bisherige Version weiterläuft. Anschließend wird nur dieser Bot neu gestartet.

Der Updater akzeptiert die neue Version erst, nachdem sie ihre Discord-Verbindung bestätigt. Schlägt der Start fehl, startet er die vorherige funktionierende Version wieder. Eine fehlgeschlagene Version wird nicht immer wieder automatisch ausprobiert. Bei Netzwerk- oder GitHub-Problemen bleibt die laufende Version aktiv; Update-Prüfungen werden mit Wartezeit wiederholt.

**Die einmalige Einrichtung auf dem PC ist erforderlich.** Das bloße Herunterladen einer ZIP oder Veröffentlichen eines Updates startet keinen Bot. Die Veröffentlichung kann aus dem Chat geprüft werden; ohne gesonderten Gerätezugang ist der aktuelle Zustand deines PCs hier nicht sichtbar.

## Token und Daten

Der Token liegt verschlüsselt unter:

```text
%LOCALAPPDATA%\PetCrackersBot\secrets\discord-token.dpapi
```

Windows DPAPI bindet die Verschlüsselung an dein Windows-Konto. Die Datei bleibt außerhalb der wechselnden Bot-Versionen. Du musst den Token bei normalen Updates und Neustarts nicht erneut eingeben. Ein anderes Windows-Konto, ein anderer Rechner oder ein zurückgesetzter Discord-Token kann eine erneute Einrichtung erfordern.

Token und private Konfiguration gehören niemals in dieses öffentliche Repository. Der Updater sendet den Token nicht an GitHub und reicht ihn nicht an npm weiter. Nur der gestartete Bot-Prozess erhält ihn für die Anmeldung bei Discord.

## Steuerung

- **STATUS-WINDOWS.bat:** aktuellen lokalen Status anzeigen.
- **STOP-WINDOWS.bat:** den verwalteten Bot beenden. Der Windows-Autostart bleibt bestehen.
- **TOKEN-AENDERN.bat:** einen zurückgesetzten/neuen Token ausdrücklich ersetzen.
- **START-WINDOWS.bat:** Einrichtung erneut ausführen beziehungsweise den verwalteten Launcher starten.

Normale Bot-Updates benötigen keine dieser Dateien erneut. Änderungen am installierten Launcher selbst erfordern eine erneute Einrichtung; neue Bot-Funktionen und Statusänderungen werden über die Versionen automatisch verteilt.

## Aufbau für die Entwicklung

- `bot/`: eigentlicher Bot und gesperrte Paketversionen.
- `updater.cjs`: unabhängiger Hintergrund-Updater und Prozessüberwachung.
- `bootstrap.json`: vollständige Startversion für eine neue Installation.
- `releases/`: unveränderliche, mit SHA-256 geprüfte Versionspakete.
- `latest.json`: aktuell freigegebene Version.
- `scripts/build-release.cjs`: Versionspaket und Zeiger erzeugen.

Beispiel für eine neue Version:

```sh
npm run check
npm test
node scripts/build-release.cjs 2026.12.07.2
```

Danach Quellcode, neues Versionspaket, `bootstrap.json` und `latest.json` gemeinsam in einem Commit veröffentlichen. Gleiche Versionsnummern dürfen nicht mit anderen Inhalten überschrieben werden. Details stehen in `AGENTS.md`.

Der Updater prüft Größe, Dateipfade und Hashes, installiert Pakete anhand der Lockdatei ohne Installationsskripte und wartet auf eine echte Ready-Meldung des Bot-Prozesses. Ein Hash prüft die Konsistenz des Pakets; die Quelle wird über HTTPS und den festen GitHub-Repository-Pfad festgelegt.

## Prüfung

Die automatischen Prüfungen testen den Wechsel zwischen Bot-Versionen, fehlgeschlagene Starts, Rückkehr zur vorherigen Version und abgewiesene Pakete. Windows-PowerShell-Dateien werden zusätzlich auf Windows geprüft. Eine echte Anmeldung bei Discord benötigt den lokal gespeicherten Token und wird nicht in öffentlichen Tests ausgeführt.

Offizielle Dokumentation: [Discord-Aktivitäten](https://docs.discord.com/developers/events/gateway-events#activity-object), [Discord-Gateway-Intents](https://docs.discord.com/developers/events/gateway#list-of-intents), [Windows-Tokenverschlüsselung](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/convertfrom-securestring?view=powershell-5.1), [GitHub-Dateizugriff](https://docs.github.com/en/rest/repos/contents).
