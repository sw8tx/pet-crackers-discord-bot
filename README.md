# Pet Crackers Discord Bot

Status: **🐾 Playing Pet Crackers**

Dieses Projekt verbindet den Bot mit einem automatischen Updater. Der Discord-Token wird einmal auf deinem Windows-PC hinterlegt und bleibt bei Code-Updates erhalten. Für Updates ist kein GitHub-Token erforderlich.

## Bewerbungen, laufende Version und sichere Bestätigungen · 2026.12.08.7

- **Bewerbungen bearbeiten:** Das Team kann Tester- und Creator-Bewerbungen mit **Claim** übernehmen, die eigene Zuständigkeit freigeben und mit **Request Info** Rückfragen stellen. Bewerber können über **Add Details** antworten. **Application History** zeigt die ursprüngliche Bewerbung, gespeicherte Rückfragen, Antworten, Zuständigkeiten und die Entscheidung in einer privaten blätterbaren Ansicht. Bestehende Bewerbungsnachrichten werden im selben Kanal aktualisiert.
- **Aktuelle Zugriffsrechte:** Neue Bewerbungsentscheidungen, Rückfragen und private Verlaufsanzeigen prüfen Administratorrechte und den privaten Kanal bis unmittelbar vor dem Speichern oder Anzeigen. Beobachtete Rollenentzüge, Mitgliedschaftsänderungen und Kanaländerungen während langsamer Abrufe stoppen die neue Aktion. Bereits angenommene Entscheidungen bleiben wiederherstellbar.
- **Support-Verlauf:** Verlorene Antworten beim Blättern führen nicht mehr zum Überspringen einer Seite. Bestehende Verlaufsansichten bleiben nutzbar. Neue Support-Aktionen und private Ausgaben beachten außerdem zwischenzeitlich beobachtete Rechteentzüge; die eigene History bleibt mit reinen Leserechten erreichbar.
- **Tatsächlich laufende Version:** `/server-status` liest die Versionsnummer aus dem gestarteten Bot-Paket. Sie bleibt auch während eines Launcher-Übergangs sichtbar; ein abweichender Launcher-Bericht wird verständlich gekennzeichnet. Ältere Pakete ohne eingebettete Versionsangabe bleiben unterstützt.
- **Vorschläge:** Neue Stimmen und Team-Reviews prüfen ihre aktuelle Quelle bis zum Speichern. Verlorene Erfolgsantworten ersetzen einen bereits gespeicherten Vote oder Review nicht mehr durch eine irreführende Fehlermeldung.
- **Giveaways und Spielcodes:** Neue Aktionen und öffentliche Aktualisierungen prüfen den Zielkanal nach späten Nachrichten- und Dateizugriffen erneut. Ein während der Veröffentlichung abgelaufener Vorgang erhält keine verspätete aktive Karte. Gespeicherte Auslosungen, exakte Code-Schreibweisen und unklare Versandversuche bleiben erhalten.
- **Member Hub:** Neue Rollenwahlen und Regelbestätigungen benötigen die aktuelle ursprüngliche Hub-Nachricht. Alte oder während der Prüfung abgelaufene Formulare verändern keine Zustimmung. Bereits gespeicherte Rollenaufträge werden weiter bearbeitet.
- **XP-Aufträge:** Fehlende oder manuell geänderte Rang-Befehle blockieren die Wiederaufnahme bereits verdienter Level-Rollen nicht mehr. Gespeicherte Level-Bindungen verwenden überall dieselbe strenge Prüfung; beschädigte Erstellmarkierungen lösen keine Rollenzuweisung aus.
- **Spätere Spielverbindung:** Der Statistikbereich prüft seinen aktuellen öffentlichen Kanal auch nach dem letzten Nachrichtenabruf. Eine verlorene Bestätigungsantwort macht eine bereits erfolgreich gespeicherte Verbindung nicht nachträglich zu einem Fehler. Ohne echtes Spiel bleibt **Coming Soon** bestehen.

Alle Bot-Funktionen kommen über das normale automatische Update. Tokens, manuelle Einstellungen, ursprüngliche Bewerbungen, bestehende Nachrichten und Anhänge bleiben erhalten.

## Setup-Diagnose und zuverlässige Rollenaufträge · 2026.12.08.5

- **Setup Checks:** `/server-status` hat eine zusätzliche private Administrator-Ansicht für die vier Kategorien, zwölf Kanäle, sieben Level-Rollen und 25 Custom-Emojis. Sie unterscheidet gespeicherte, aktuell gefundene und erfolgreich geprüfte Ressourcen. Fehlende Belege bleiben als unbekannt erkennbar. Manuelle Namen, Berechtigungen und gelöschte Ressourcen werden nicht automatisch repariert.
- **Konkrete Hinweise:** Die Diagnose erkennt unpassende Kanaltypen und Kategorien, private statt öffentliche Ziele, Rollenrechte, Hierarchie, kanalbezogene Rollenüberschreibungen sowie eingeschränkte oder nicht verfügbare Emojis. Aufrufe teilen für 30 Sekunden ein Ergebnis; die eigentliche Bestandsabfrage hat eine gemeinsame Grenze von sechs Sekunden. Der aktuelle Administratorzugriff wird vor und nach dieser Abfrage geprüft.
- **Beschädigte Einrichtung:** Ein bereits korrekt registrierter Statusbefehl bleibt zur Diagnose einer fehlenden oder beschädigten Kanalbindung nutzbar. Er verwendet ausschließlich seine bestehende Bot-/Server-/Befehlsbindung und legt keine neue Einrichtung an.
- **Rollenfortschritt:** Der Member Hub zeigt noch ausstehende gespeicherte Rollenauswahlen als wartend an. Neu erteiltes Manage Roles wird bei der Level-Einrichtung frisch erkannt. Die XP-Rollenvergabe prüft außerdem nach dem dauerhaften Speichern ihres Auftrags, ob zwischenzeitlich beobachtete Rollen- oder Kanaländerungen den Vorgang unsicher machen.
- **Icons und Schutzfälle:** Nicht allgemein nutzbare Custom-Emojis wechseln auf passende Unicode-Symbole, auch wenn ihre Einschränkungsrolle nicht im SDK-Cache liegt. Widersprüchliche Honeypot-Daten können keinen fremden Timeout als eigenen ausgeben und dadurch zum Löschen freigeben.

Diese Änderungen werden als normales Bot-Update ausgeliefert. Vorhandene Tokens, Profile, Entscheidungen, Kanal-IDs und manuelle Einstellungen bleiben erhalten.

## Sichere Übergänge und private Ausgaben · 2026.12.08.4

- **Sauberer Bot-Stopp:** Wenn der Launcher unerwartet verschwindet und die Prozessverbindung abbricht, nimmt der Bot keine neuen Aufgaben mehr an. Bereits laufende Arbeit nutzt dieselbe begrenzte Abschlussphase wie ein regulärer Neustart.
- **Gespeicherte Kanalstruktur:** Alle Verbraucher prüfen jetzt denselben vollständigen Vertrag für Kategorien, Kanäle und offene Einrichtungsschritte. Doppelte IDs, unbekannte Schlüssel und widersprüchliche Abschlussmarkierungen werden als Datenfehler behandelt. Gültige, noch unvollständige Einrichtung bleibt unterstützt.
- **Rollen:** Direkt vor automatischen Rollenänderungen werden aktuelle Rechte, Namen, Verwaltung, Hierarchie und Kanalüberschreibungen geprüft. Eine während des Abrufs geänderte Rolle wird nicht aufgrund eines älteren Zwischenergebnisses vergeben oder entfernt. Bewerbungsrollen prüfen zusätzlich den privaten Quellkanal im selben aktuellen Abgleich.
- **Private Vorgänge:** Support, Bug Reports, Bewerbungen und Honeypot-Prüffälle prüfen ihren privaten Kanal nach Nachrichtenabrufen und vor neuen Ausgaben erneut. Bereits gespeicherte Angaben, Anhänge und Entscheidungen bleiben erhalten, wenn eine manuelle Rechteänderung die weitere Bearbeitung blockiert.
- **Zusätzliche Launcher-Korrektur:** Ein angeforderter Stopp gilt erst nach dem tatsächlichen Prozessende als bestätigt. Solange das alte Kind weiterläuft, startet der korrigierte Launcher keinen zweiten Bot und gibt seine Installationssperre nicht frei. Dieser Teil liegt außerhalb des automatischen Bot-Pakets und wird erst mit einer Aktualisierung des Launchers wirksam; der gespeicherte Token bleibt erhalten.

Die Bot-Korrekturen kommen über den bestehenden Auto-Updater ohne neue Token-Eingabe. Roblox bleibt bis zu einer echten Spielverbindung bei **Coming Soon**. Das transparente Rules-Banner und die öffentliche Hauptnachricht ohne Kartenhintergrund bleiben erhalten.

## Verlässliche Einrichtung und gespeicherte Vorgänge · 2026.12.08.3

- **Kanäle und Icons:** Unklare Antworten auf einen Erstellversuch bleiben gespeichert. Der Bot prüft den tatsächlichen Serverbestand, bevor er weitermacht. Zwischenzeitlich vorhandene Kanäle oder Emojis führen zu keinem doppelten Erstellen. Ein fehlender Einrichtungsindex bei erhaltenen Bot-Daten startet keine neue Einrichtung auf einem anderen Server.
- **Giveaways und Codes:** Gespeicherte Einträge und ihre aktiven Reservierungen werden zusammen geprüft. Beschädigte Zuordnungen werden als Fehler gemeldet. Ältere Daten werden in begrenzten Schritten überprüft; bereits angenommene Auslosungen, Ablaufzeiten und Veröffentlichungen laufen dabei weiter. Neue Einträge warten, bis ihre freie Kapazität sicher feststeht.
- **Bewerbungsentscheidungen:** Ein während einer Rechteprüfung abgelaufenes oder ersetztes Ablehnungsformular verändert keine Bewerbung. Die aktuelle Zuordnung wird unmittelbar vor dem Speichern nochmals geprüft.
- **Bug Reports:** Jede Speicherung hält die Lesegrenze ein. Schließen, Wiederöffnen, Rückfragen und Zuständigkeitswechsel prüfen vorab den benötigten Platz. Neue Einträge lassen Raum zum späteren Schließen. Bereits gespeicherte Vorgänge, ursprüngliche Angaben und Anhänge bleiben erhalten.
- **Diagnose:** `/server-status` unterscheidet aktuelle Prüfungen, überfällige Berichte und auffällige Zeitstempel. Erfolgreiche einmalige Einrichtung erscheint als **Setup completed**. Laufende Datenprüfungen zeigen verständliche Fortschrittsangaben; unbekannte oder private Felder werden nicht angezeigt.

Die Veröffentlichung verwendet weiterhin den vorhandenen Update-Weg. Es ist keine erneute Token-Eingabe erforderlich. Ohne Zugriff auf die Windows-Instanz ist ihre tatsächliche Übernahme getrennt von der Veröffentlichung zu prüfen.

## Sichere Rollen und überprüfte Ticket-Verweise · 2026.12.08.2

- **Rollenwahl:** Eine bestätigte Auswahl wird zusammen mit ihrem Formular-Kennzeichen gespeichert. Verlorene API-Antworten oder ein Neustart machen das alte Menü nicht erneut verwendbar. Für eine weitere Änderung öffnest du **Choose Roles** neu; alte Menüs aus der vorherigen Version bitten einmalig darum.
- **Level-Rollen:** Beschädigte gespeicherte Aktionen können weder eine noch nicht verdiente Rolle vergeben noch eine manuell gehaltene Rolle entfernen. Ein fehlender XP-Index bei vorhandenen Rang-Befehlen wird als Fehler behandelt. Unklare Antworten auf eine Rollenerstellung führen zu keiner blinden zweiten Erstellung.
- **My Ticket / My Applications / My Report:** Die Rückverweise prüfen den privaten Kanal, seine Kategorie, Berechtigungen und ursprüngliche Bot-Nachricht. Gelöschte oder veränderte Ziele liefern eine passende Erklärung. Vorhandene Daten und Anhänge werden dabei nicht geändert.
- **Geschlossene Bug Reports:** **My Report** findet nach dem Schließen auch den zuletzt verwendeten archivierten Report; ein aktiver Report hat Vorrang. Die begrenzte Liste zuletzt verwendeter Reports betrifft nur diese Navigation, nicht die Aufbewahrung der Reports oder Dateien.
- **Verbindung und Diagnose:** Die Überwachung prüft die tatsächlichen Discord-Verbindungen zusätzlich zum allgemeinen Initialisierungsstatus der Bibliothek. Teilweise Wiederverbindungen verschieben den Neustart-Wächter nicht unbegrenzt, und **/server-status** zeigt eine wiederverbindende Instanz nicht fälschlich als verbunden.
- **Öffentliche Panels:** Nach langsamen Nachrichtenabfragen wird der Zielkanal erneut geprüft. Ein inzwischen privater, gelöschter oder anders zugeordneter Kanal wird nicht als gültiges Ziel zum Posten oder Aktualisieren behandelt.
- **Server Guide:** Beschreibt die vorhandenen Buttons für Regeln, Rollen, Profil, Support, Bug Reports und Bewerbungen genauer. Fehlermeldungen nennen die jeweilige Ansicht und den passenden nächsten Schritt.

Die Änderungen verwenden den vorhandenen Updater und gespeicherten Token. Das Spiel bleibt **Coming Soon**, das transparente Rules-Banner bleibt erhalten.

## Mitgliederprofil und verlässliche Schutzfälle · 2026.12.08.1

- **My Profile:** Zeigt die eigenen gespeicherten XP, das aktuelle Level, den Fortschritt zum nächsten Level und zur nächsten Meilenstein-Rolle. Tatsächlich vorhandene Rollen, Benachrichtigungen, Plattformen und noch ausstehende Auswahländerungen stehen getrennt. Umbenannte oder manuell entfernte Rollen werden ehrlich angezeigt. Der Aufruf vergibt keine XP und ändert keine Rollen.
- **Honeypot-Prüffälle:** Ein nicht gesendeter Timeout kehrt zur Team-Prüfung zurück. Ein gesendeter, aber nicht bestätigter Timeout bleibt ausdrücklich unbestätigt und wird nicht erneut gesendet. Ein bestätigter Timeout behält seine ursprüngliche Frist. Beschädigte Fristen oder widersprüchliche gespeicherte Entscheidungen führen zu keiner Moderationsaktion.
- **Spätere Spielverbindung:** `Connect Game` prüft aktuelle Rechte, Nachricht, Kanal und Formular auch nach dem Roblox-Abruf. Neue Formulare und andere Administratoren teilen eine gespeicherte Begrenzung von einem Verbindungsversuch je zwei Minuten. Normale automatische und manuelle Statistikabrufe teilen ihre eigene Zweiminutenfrist; eine Roblox-Sperre pausiert beide zusammen. Fehlversuche erhalten das bisherige Spiel und seine letzten Werte.
- **Private Diagnose:** `/server-status` prüft die aktuellen Administratorrechte vor jeder neuen Ansicht, auch nach langsamen Berechtigungsprüfungen. Entzogene oder nicht überprüfbare Rechte liefern keine neue Diagnoseansicht.
- **Rules-Icons:** Rollenbeschränkte oder nicht zum gespeicherten Icon-Pack passende Emojis werden auch im bisherigen Rules-Panel durch normale Emojis ersetzt. Die bestehende Nachricht, das alte transparente Banner und die Darstellung ohne Kartenhintergrund bleiben erhalten.

Das Spiel bleibt ohne echte Place-ID **Coming Soon**. Diese Bot-Funktionen benötigen keine neue Launcher-Installation und keine erneute Token-Eingabe.

## Support-Aktivität und nachvollziehbare Team-Entscheidungen · 2026.12.07.16

- **Support-Tickets:** `Request Info` und `Add Details` öffnen kurze private Formulare. Die Übersicht zeigt, ob eine Antwort vom Mitglied oder vom Team aussteht. `Ticket History` enthält die vollständige ursprüngliche Anfrage und jede über die Ticket-Buttons gespeicherte Aktion, seitenweise und nur für berechtigte Personen. Nachrichten und Anhänge bleiben im privaten Kanal erhalten.
- **Bestehende Tickets:** Ältere Übersichten werden in derselben Nachricht erweitert, auch in geschlossenen Tickets. Frühere, damals nicht gespeicherte Aktionen werden nicht erfunden. Die letzte von 100 Aktivitätspositionen bleibt zum Schließen frei; volle Archive bleiben lesbar.
- **Vorschläge:** Neue Team-Entscheidungen brauchen eine kurze öffentliche Begründung. `View Review History` zeigt die letzten 50 gespeicherten Entscheidungen mit Person und Zeitpunkt. Ein veraltetes Formular überschreibt keine neuere Entscheidung.
- **Aktuelle Team-Rechte:** Neue Bewerbungsentscheidungen, private Bug-Exporte, Ticket-Aktionen, Vorschlagsbewertungen, Giveaways und Spielcodes prüfen Administratorrechte erneut. Nach dem Abruf werden auch die betreffende Kanalberechtigung und die ursprüngliche Bot-Nachricht nochmals geprüft. Bereits gespeicherte Entscheidungen behalten ihre Wiederherstellung.
- **Giveaway-Ablauf:** Ein früher eingereichter Abbruch behält seinen Platz vor späteren Klicks, auch wenn seine Discord-Bestätigung langsamer kommt. Nach der Ablaufzeit erfolgt die gespeicherte reguläre Auslosung; ein verspäteter Abbruch ersetzt sie nicht.
- **Formulare:** Ein neu geöffnetes Formular bleibt schnell bedienbar, während eine frühere Einreichung auf Rechteprüfungen wartet. Alte, ersetzte oder inzwischen abgelaufene Formulare verändern keinen neuen Vorgang.

Die normale Bot-Erweiterung verwendet weiterhin den vorhandenen Auto-Updater und gespeicherten Token. Für den gewählten kostenlosen Cloudbetrieb sind ein [Railway-Dienst mit 500 MB dauerhaftem Speicher und das Containerpaket](docs/RAILWAY.md) vorbereitet. Der Bot ist dort noch nicht gestartet: Die vorhandenen Windows-Daten und der bestehende Token müssen zuerst sicher übernommen und der lokale Autostart deaktiviert werden. Der Free-Tarif hat ein monatliches Nutzungslimit; tatsächlicher Dauerbetrieb ist noch nicht bestätigt.

## Bedienung und sichere Wiederherstellung · 2026.12.07.15

- **Giveaways und Codes:** Die vorhandenen Listen öffnen private Ansichten mit Vor/Zurück, Aktualisieren und passenden Filtern. Gespeicherte Auslosungen, abgelaufene Codes und zurückgezogene Einträge bleiben auffindbar. Eine fällige Auslosung zeigt bis zum gespeicherten Ergebnis **Drawing pending**; der Listenaufruf lost nicht erneut aus.
- **My Suggestions:** Eigene Vorschläge sind vollständig seitenweise erreichbar. Gelöschte ursprüngliche Karten werden als nicht verfügbar gekennzeichnet und beim Blättern nicht neu gepostet.
- **/server-status → Permission Checks:** Prüft gezielt die derzeit gemeldeten Rechteprobleme, zeigt konkrete fehlende Rechte und unterscheidet unklare Ergebnisse. Die Übersicht selbst bleibt schnell; private Ticketinhalte werden nicht gelesen.
- **Private Tickets und Bewerbungen:** Bestehende Vorgänge bleiben auch nach Verlust des öffentlichen Ausgangskanals bedienbar. Alte erneut zugestellte Bug-Report-Aktionen überschreiben keine neuere Zuständigkeit oder Schließung. Inkonsistente Zuordnungen liefern keinen Link auf einen fremden privaten Report.
- **Server-Schutz:** Neue Moderationsaktionen prüfen die aktuellen Team-Rechte. Eine noch nicht ausgeführte Aktion wird bei entzogener Berechtigung verworfen; bereits ausgeführte Aktionen werden weiterhin ohne doppelte Bestrafung abgeglichen.
- **Discord-Oberflächen:** Private Antworten der eigenen Discord-Anwendung werden korrekt erkannt. Das behebt einen tatsächlichen Formatunterschied zu gewöhnlichen Bot-Nachrichten, etwa bei Rollenmenüs und privaten Aktualisierungsbuttons.
- **Verbindungsüberwachung:** Korrekturen der Windows-Uhr können den Wiederverbindungs-Watchdog nicht mehr vorzeitig auslösen oder dauerhaft aufhalten.

Das Spiel bleibt ohne veröffentlichte Place-ID **Coming Soon**. Das alte transparente Rules-Banner, die sieben Level-Rollen, die gespeicherten Zugangsdaten und der bestehende Update-Weg bleiben erhalten.

## Zuverlässigkeitsupdate · 2026.12.07.14

- Ein geplanter Neustart lässt bereits angenommene Interaktionen und Speicherarbeiten zuerst abschließen. Nach höchstens fünf Sekunden endet der Prozess weiterhin, damit der vorhandene Updater zuverlässig übernehmen kann.
- Ein bereits privates Support-Ticket bleibt auch nach dem Löschen des öffentlichen Support-Kanals bedienbar. Seine private Kanalbindung und Berechtigungen werden unverändert geprüft.
- Verlorene Antworten auf Discord-Formulare oder private Bestätigungen führen bei Vorschlägen, Giveaways und Spielstatistiken nicht mehr zu einer zweiten Erstantwort oder einer unbestätigten Folgeaktion.
- Eine rückwärts korrigierte Systemuhr blockiert spätere Roblox-Abfragen nicht dauerhaft. Zeitlich unplausible letzte Werte werden als älterer Stand gekennzeichnet. Ohne Spiel-ID bleibt die Anzeige **Coming Soon**.

Die Erweiterungen kommen über den bestehenden Auto-Updater. Launcher und gespeicherter Token bleiben kompatibel.

## Server-Ausbau · 2026.12.07.13

Diese Version ergänzt Rollen zum Selbstauswählen, einen privaten Support Desk, native Giveaways, verwaltete Spielcodes, einen Honeypot mit manueller Team-Prüfung, öffentliche Roblox-Statistiken und die private Diagnose **/server-status**. Alle Discord-Texte sind auf Englisch. Die vorhandenen 25 Icons werden in den neuen V2-Oberflächen verwendet; das gewünschte alte, transparente Rules-Banner bleibt erhalten.

| Wo? | Neue Funktion |
| --- | --- |
| **welcome** | Member Hub: Rollenwahl, Regel-Bestätigung, eigenes Profil, Server Guide und Icon Pack. |
| **support** | Support Desk für General Help, Player Report, Appeal und Partnership; daneben die vorhandenen Tester-/Creator-Bewerbungen. |
| **giveaways** | Giveaway Hub mit Erstellen, Teilnehmen, Verlassen, automatischer Auslosung und Team-Verwaltung. |
| **codes** | Game Codes: vom Team veröffentlichte Codes mit Beschreibung, optionalem Ablaufdatum und Rücknahme. |
| **updates** | Roblox Live Stats mit aktuellem Spielerstand, Besuchen, Favoriten und Servergröße, sobald das richtige Spiel verbunden ist. |
| **Server Safety** | Deutlich markierter Honeypot und ein ausschließlich für Administratoren und Bot sichtbares Prüfprotokoll. |
| **/server-status** | Nur für Administratoren: aktuelle Verbindung, Laufzeit, Version dieser Instanz und Zustand der einzelnen Systeme. |

Der vorhandene Updater übernimmt die Veröffentlichung beim nächsten erfolgreichen Abruf. Der gespeicherte Token bleibt erhalten. Ohne Geräte- oder Discord-Zugriff kann die Veröffentlichung hier geprüft werden, aber nicht der tatsächliche Empfang durch einen bestimmten Windows-Prozess.

## Automatisches Server-Layout

Die Version `2026.12.07.2` richtet beim nächsten automatischen Bot-Start zwölf Kanäle in vier Kategorien ein. Eine bereits eingerichtete Installation benötigt dafür keinen erneuten Download und keine erneute Token-Eingabe.

| Kategorie | Kanäle |
| --- | --- |
| Start Here | 👋・welcome · 📜・rules · 📢・announcements · 🛠️・updates |
| Pet Crackers | 🎁・giveaways · 🎟️・codes · 💡・suggestions |
| Community | 💬・general · 📸・media · 🔊・hangout (Sprache) |
| Support | 🐛・bug-reports · 🎫・support |

Neue Informationskanäle werden für normale Mitglieder schreibgeschützt angelegt. Passende vorhandene öffentliche Kanäle werden weiterverwendet; ihre Nachrichten und Berechtigungen bleiben erhalten. Die Kanaleinrichtung selbst postet keine Nachrichten; die Funktions-Panels werden anschließend separat eingerichtet. `support` bleibt öffentlich und enthält den Support Desk sowie das Bewerbungs-Panel. Eingereichte Support-Tickets, Bug Reports sowie Tester- und Creator-Bewerbungen erhalten jeweils private Kanäle. Der Ausbau ergänzt nur die beiden eigenen Sicherheitskanäle; die vorhandenen zwölf Hauptkanäle werden nicht neu angelegt.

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
| Visit Game | Antwortet ohne Spielverbindung genau mit `Game will be available soon.`; nach geprüfter Verbindung öffnet eine private Antwort den richtigen Roblox-Link. |
| Server Rules | Respekt, sichere Inhalte, passende Kanäle, Fairplay, Meldungen und Teamregeln. |
| Level Perks | Sieben Stufen: 1, 5, 10, 25, 50, 75 und 100, mit passenden Rollenfarben und geplanten späteren Belohnungen. |
| Booster Perks | Custom Role und bevorzugte Bearbeitung auf Anfrage beim Team sowie ausdrücklich geplante kosmetische Spielbelohnungen. |
| Content Creator | Private Bewerbung über **Apply as Creator** im Support-Kanal, mit Profilen, Beispielen und Content-Plänen. |
| Links | TikTok, YouTube und Roblox Group stehen auf `Placeholder`; Game zeigt nach Verbindung den geprüften Roblox-Link, vorher `Coming soon`. |
| Codes | Verweist auf die vom Team verwaltete Code-Liste und erklärt das Einlösen im Spiel. |
| Giveaways | Anleitung für den Giveaway Hub, Teilnahme, automatische Auslosung und Erstellung durch Administratoren. |

Button-Antworten sind nur für die klickende Person sichtbar. Der Bot nutzt die importierten Pet-Crackers-Icons, sobald sie verfügbar sind; bis dahin passende Unicode-Emojis. Der Standard-Intent `GuildExpressions` hält den Emoji-Bestand aktuell, auch wenn Icons später gelöscht oder umbenannt werden. Dafür ist kein zusätzlicher Schalter im Developer Portal nötig. Das Panel wird bei Änderungen in derselben Nachricht aktualisiert und bei einem Neustart nicht erneut gepostet. Die Buttons funktionieren auch nach einem Neustart weiter.

Das Panel erklärt die sieben Level-Rollen und das aktive XP-System. Spielbelohnungen bleiben als geplant gekennzeichnet; der Bot verteilt keine In-game-Items. Private Bug Reports, Tester- und Creator-Bewerbungen sowie der allgemeine Support Desk sind implementiert. Giveaways werden von Administratoren angelegt und anschließend automatisch ausgelost.

Der Bot benötigt im Regelkanal **Kanal ansehen**, **Nachrichten senden** und **Nachrichtenverlauf lesen**. Er speichert die zugeordnete Server-, Kanal- und Nachrichten-ID in `%LOCALAPPDATA%\PetCrackersBot\community-panel.json`; das Ergebnis steht in `community-panel-status.json`. Ein gültig gespeicherter öffentlicher Regelkanal kann bereits verwendet werden, während andere Kanäle noch auf ihre Einrichtung warten. Ohne gespeicherte Regelkanal-ID oder bei fehlenden Rechten wartet das Panel weiter.

Für diese ausdrücklich angeforderte Überarbeitung darf der Bot ein gelöschtes älteres Panel einmal wiederherstellen. Dafür muss Discord eindeutig bestätigen, dass die alte Nachricht nicht mehr existiert. Vor dem Senden gleicht der Bot den Verlauf ab; eine bereits vorhandene eigene Panel-Nachricht wird weiterverwendet. Verbindungsfehler, fehlende Rechte oder ein unvollständiger Verlauf lösen keine Ersatznachricht aus. Nach erfolgreicher Anwendung dieser Überarbeitung werden spätere manuelle Löschungen respektiert.

Die Version `2026.12.07.9` enthält den anschließend ausdrücklich gewünschten erneuten Zustellauftrag für das korrigierte Panel. Ein gelöschtes Panel der vorherigen Version darf nach den genannten Prüfungen einmal neu gesendet werden, auch wenn der frühere Wiederherstellungsauftrag bereits abgeschlossen war. Ein vorhandenes eigenes Panel wird direkt aktualisiert. Der neue Auftrag wird dauerhaft als erledigt gespeichert und erzeugt keine wiederkehrenden Nachrichten.

Das aktuell verwendete Hauptbanner liegt unter `assets/panels/community-v1/banner.webp` ([Designvorgaben](assets/panels/community-v1/README.md)). Die sieben Info-Seiten verwenden die Bilder aus `assets/panels/community-v2/` ([Designvorgaben und Exportdaten](assets/panels/community-v2/README.md)). Alle bereits veröffentlichten Bilder bleiben unverändert erhalten.

## Private Bug Reports mit Datei-Upload

Ab Version `2026.12.07.10` veröffentlicht der Bot ein englisches **Bug Reports**-Panel im bereits gespeicherten Kanal **🐛・bug-reports**. Es verwendet das transparente Bugs-Buch mit Pet-Crackers-Schriftzug und steht ohne gefüllten Kartenhintergrund direkt im Chat. Vorhandene eigene Panels werden aktualisiert; Neustarts erzeugen keine weiteren Kopien.

**Report a Bug** öffnet ein echtes Discord-Pop-up mit kurzem Titel, Fehlerbeschreibung, Schritten zum Nachstellen, optionalem erwarteten Ergebnis und einem optionalen Dateifeld. Es sind bis zu **drei Dateien mit zusammen höchstens 8 MiB** erlaubt. Die Prüfung erfolgt vor der Erstellung des privaten Channels. Erfolgreich eingereichte Anhänge werden als tatsächliche Dateien in die Report-Nachricht übernommen, damit der Report nicht auf die kurzlebigen Upload-Links des Formulars angewiesen ist.

Nach dem Absenden erstellt der Bot einen privaten Textkanal in einer eigenen privaten Kategorie **Bug Reports**. Sichtbar ist er für die meldende Person, den Bot und Serveradministratoren. Ohne ausdrücklich konfigurierte Team-Rolle bekommen andere Mitglieder oder Rollen keinen zusätzlichen Zugang. **My Report** führt zum eigenen offenen Report; **Reporting Tips** zeigt Hinweise nur der klickenden Person. Pro Mitglied ist ein Report gleichzeitig offen. **Visit Game** verwendet die geprüfte Spielverbindung oder antwortet ohne Verbindung mit `Game will be available soon.`

Die meldende Person oder ein Serveradministrator kann **Close Report** verwenden. Der Kanal bleibt als schreibgeschütztes Archiv erhalten; es werden keine Nachrichten oder Dateien gelöscht. Danach kann die Person eine neue Fehlermeldung öffnen. Nach einem Neustart setzt der Bot gespeicherte Vorgänge fort und gleicht unklare Antworten mit Discord ab, bevor er weitere Kanäle oder Nachrichten anlegt.

Der Bot braucht **Kanäle verwalten**, **Rollen verwalten** (zum Bearbeiten der Kanalberechtigungen), **Kanal ansehen**, **Nachrichten senden**, **Nachrichtenverlauf lesen** und **Dateien anhängen**. Außerdem prüft er die Rechte **Öffentliche Threads erstellen**, **Private Threads erstellen** und **Nachrichten in Threads senden**, um diese für Report-Mitglieder ausdrücklich sperren zu können. Bei fehlenden Rechten wartet die Einrichtung, während der Bot online bleibt. Der allgemeine Support Desk verwendet ein eigenes Formular und eigene private Kanäle.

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

Die Erweiterung verwendet den vorhandenen Token und denselben automatischen Updater. Sie setzt bestehende Report-Daten nicht zurück. Support und Bewerbungen werden von eigenen Modulen mit jeweils eigener Zustandsdatei verwaltet.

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

## Member Hub und frei wählbare Rollen

Der Member Hub liegt im gespeicherten **welcome**-Kanal. **Choose Roles** öffnet eine private Auswahl mit sieben optionalen Rollen:

| Gruppe | Rollen |
| --- | --- |
| Benachrichtigungswünsche | Game Updates · Giveaway Ping · Playtest Ping · Event Ping |
| Spielplattform | PC Player · Mobile Player · Console Player |

Die Auswahl speichert den gewünschten vollständigen Zustand dieser sieben Rollen. Nicht gewählte Rollen aus dieser Auswahl werden entfernt, andere Mitgliedsrollen bleiben unberührt. Es werden keine Nachrichten oder Pings allein durch die Auswahl versendet. **I've Read the Rules** vergibt zusätzlich **Community Member** als einfache Bestätigung; dies ist keine Identitätsprüfung und schaltet keinen privaten Bereich frei.

**My Profile** zeigt die aktuellen Rollen und eine eventuell noch ausstehende Änderung. **Server Guide** verlinkt die vorhandenen Bereiche; **Icon Pack** zeigt alle 25 Pet-Crackers-Icons mit verständlichen Namen. Neue Rollen haben null Berechtigungen, sind nicht erwähnbar und werden nicht separat in der Mitgliederliste gruppiert. Vor einer automatischen Rollenvergabe prüft der Bot auch kanalbezogene Rollen-Berechtigungen: Eine Rolle, die darüber Zugang gewährt oder einschränkt, wird nicht als harmlose Auswahl- oder Belohnungsrolle übernommen.

Rollen und laufende Änderungen sind dauerhaft gespeichert. Gelöschte oder nachträglich veränderte zugeordnete Rollen werden nicht still ersetzt. Eine bereits bestätigte ausstehende Rollenänderung kann auch dann abgeschlossen werden, wenn das öffentliche Panel später manuell gelöscht wurde.

## Allgemeiner privater Support Desk

Im bestehenden **support**-Kanal öffnet **Choose a support area** direkt ein natives Formular. Es gibt **General Help**, **Player Report**, **Appeal** und **Partnership**. Das Formular fragt nach einem kurzen Betreff, den Details und optional dem Roblox-Benutzernamen. Screenshots oder Dateien können anschließend im privaten Ticket hochgeladen werden; im allgemeinen Support-Formular gibt es kein Upload-Feld. Das separate Bug-Formular behält seinen Datei-Upload.

Pro Person darf ein allgemeines Support-Ticket aktiv sein. Die private Kategorie **Support Tickets** enthält jeweils einen Kanal für die anfragende Person, den Bot und Serveradministratoren. **My Ticket** führt zum aktuellen beziehungsweise letzten eigenen Ticket. Die Regeln gelten unabhängig vom eigenen aktiven Bug Report oder einer Bewerbung.

Administratoren können **Claim** verwenden; **Release** steht nur der Person zu, die das Ticket übernommen hat. Die anfragende Person oder ein Administrator kann das Ticket schließen und später denselben Kanal wieder öffnen, sofern kein anderes eigenes Support-Ticket offen ist. Ein geschlossenes Ticket bleibt mit allen Nachrichten und Dateien als schreibgeschütztes Archiv erhalten. Ein Neustart mitten im Schließen oder Wiederöffnen führt den gespeicherten Vorgang weiter. Der Bot erstellt für allgemeine Tickets keinen Chat-Export.

## Native Giveaways

**Create Giveaway** öffnet für Administratoren ein Formular mit Preis, Dauer, Gewinnerzahl und optionalen Details. Erlaubt sind **10 Minuten bis 7 Tage**, **1 bis 10 Gewinner** und höchstens **10 gleichzeitig laufende Giveaways**. Zwischen Erstellungen derselben Person liegt mindestens eine Minute.

Mitglieder wählen **Enter** oder **Leave** direkt auf der Giveaway-Nachricht. Pro Person zählt eine Teilnahme; Bots und verspätete Einträge werden abgewiesen. Nach Ablauf lost der Bot innerhalb seines regulären Prüfzyklus von ungefähr einer Minute aus. Die Auswahl erfolgt zufällig ohne doppelte Gewinner. Gibt es weniger Teilnehmer als Gewinnerplätze, gewinnen nur die tatsächlich vorhandenen Teilnehmer.

Die Gewinner werden dauerhaft festgehalten, bevor die Ergebnis-Nachricht bearbeitet wird. Verlorene Antworten oder Neustarts lösen keine neue Auslosung aus. Administratoren können vorzeitig beenden oder mit Begründung abbrechen. **Active Giveaways** listet laufende Aktionen. Der Bot verschickt keine DMs, verteilt keine Items und garantiert keine Preislieferung; Prüfung der Teilnahmebedingungen und Übergabe des Preises übernimmt das veranstaltende Team.

## Vom Team verwaltete Spielcodes

Im bestehenden **codes**-Kanal erscheint ein Game-Codes-Panel. Ohne Einträge zeigt es, dass noch keine Codes veröffentlicht wurden. Administratoren können über **Add Code** einen Code, eine kurze Beschreibung der Belohnung und optional die Gültigkeitsdauer in Tagen eintragen. Das Formular weist darauf hin, dass Absenden den Eintrag öffentlich im Codes-Kanal veröffentlicht.

Codes bestehen aus höchstens 40 Buchstaben, Ziffern, Unterstrichen oder Bindestrichen. Die eingegebene Groß-/Kleinschreibung bleibt zum Kopieren und Einlösen erhalten. Nur die Duplikatprüfung ignoriert Groß-/Kleinschreibung, damit derselbe Code nicht zweimal angelegt wird. Eine bekannte Gültigkeitsdauer liegt zwischen 1 und 365 Tagen; ein leeres Feld bedeutet, dass kein Ablaufdatum angegeben wurde. Es können höchstens 25 Einträge gleichzeitig gelistet sein.

Jede Karte zeigt den kopierbaren Code, die vom Team angegebene Belohnung, die veröffentlichende Person sowie den bekannten Ablaufzeitpunkt. **Active Codes** führt zu den derzeit gelisteten Einträgen. Der Bot markiert abgelaufene Codes automatisch und erlaubt Administratoren eine Rücknahme mit Begründung. Wiederholte Anfragen und Neustarts erzeugen keine zweiten Karten; manuell gelöschte Karten werden nicht wiederhergestellt.

Der Status **Listed** bedeutet ausschließlich, dass das Team diesen Code veröffentlicht hat. Der Bot kann die Einlösbarkeit im Spiel nicht prüfen und gibt keine Items aus. Das Einlösen erfolgt im tatsächlichen Spiel nach dessen Anleitung. Es werden keine Beispielcodes als vermeintlich gültige Belohnungen veröffentlicht.

## Honeypot und Server-Schutz

Der Bot legt eine eigene Kategorie **Server Safety** mit **⛔・do-not-interact** und dem privaten **security-log** an. Der Honeypot ist ausdrücklich als Bereich markiert, in dem Mitglieder nichts schreiben sollen. Er enthält kein Gewinnversprechen und keine Aufforderung zur Verifizierung. Normale Mitglieder haben dort 60 Sekunden Slowmode und können keine Dateien, Embeds, Massen-Erwähnungen oder Threads erstellen.

Eine frische Nachricht eines normalen Mitglieds erzeugt einen privaten Prüffall. Gespeichert werden nur Mitglied, Nachrichtenlink, Zeit und Anzahl der Treffer; Nachrichtentexte und Anhänge werden nicht kopiert. Wiederholte Treffer derselben Person innerhalb einer Minute werden zusammengefasst. Bots, Webhooks, Systemnachrichten, Serverinhaber und Administratoren werden nicht als Treffer behandelt.

**Ein Treffer löst keine automatische Strafe aus.** Ein Administrator prüft den Fall und wählt **Dismiss** oder ausdrücklich **Timeout 10m**. Der Bot prüft vorher seine Rechte, die Rollenhierarchie und vorhandene Moderation. Ein Timeout behält bei Wiederholung dieselbe Endzeit. **Clear Timeout** entfernt nur den unveränderten Timeout, den dieser Fall tatsächlich ausgelöst hat; separate Team-Moderation bleibt erhalten.

Wenn **Server verwalten / Manage Guild** verfügbar ist und noch keine entsprechende Regel existiert, ergänzt der Bot eine native Discord-AutoMod-Regel gegen übermäßige Erwähnungen mit einem Grenzwert von acht eindeutigen Mitglieds-/Rollen-Erwähnungen. Diese blockiert die Nachricht; sie setzt keinen automatischen Timeout. Bestehende Regeln sowie spätere Team-Änderungen, Deaktivierungen oder Löschungen werden respektiert. Fehlt das optionale Recht, kann der Honeypot trotzdem eingerichtet werden. Für manuell ausgelöste Timeouts benötigt der Bot **Mitglieder moderieren / Moderate Members** und eine passende Rollenhierarchie.

## Roblox Live Stats

Der Nutzer hat bestätigt, dass es noch keinen Roblox-Spiel-Link beziehungsweise keine veröffentlichte Place-ID gibt. Das Panel im gespeicherten **updates**-Kanal zeigt deshalb vorerst **Coming Soon** und den Hinweis zum bevorstehenden Spielstart. Sobald das richtige Spiel veröffentlicht und verbunden ist, zeigt es öffentliche Daten von Roblox: **Playing now**, **Total visits**, **Favorites** und **Players per server**. Es werden keine Beispielwerte als echte Spielerzahlen angezeigt.

Ein Serveradministrator kann über **Connect Game** den öffentlichen Roblox-Spiel-Link oder eine Place-ID eingeben. Der Bot löst die Place-ID über Roblox in die zugehörige Experience auf und prüft die Antwort, bevor er sie speichert. Dafür werden keine Roblox-Cookies, Passwörter oder API-Schlüssel benötigt. Eine neue Eingabe ersetzt die bisherige Verbindung ausdrücklich. **Visit Game** im Rules-Panel, bei Bug Reports und bei den Statistiken verwendet anschließend dieselbe geprüfte Verbindung. Andere Social-Links bleiben Platzhalter.

Öffentliche Daten werden ungefähr alle zwei Minuten abgefragt. **Refresh** verwendet denselben Cache, damit viele Klicks keine Abrufwelle auslösen. Bei einem Fehler bleiben die letzten erfolgreichen Werte mit **Last known values** und einem Zeitstempel sichtbar. Roblox kann seine eigenen Werte zwischenspeichern. Favoriten oder andere nicht gelieferte Werte stehen auf **Unavailable**, nicht auf einer geratenen Null.

Hatches, Coins, Verkäufe und individuelle Spielstände sind keine öffentlichen Experience-Statistiken. Dafür fehlt in diesem Projekt eine Verbindung zum tatsächlichen Roblox-Spielcode; sie werden nicht als bereits angebunden dargestellt.

## Private Server-Diagnose

**/server-status** ist ein einzelner serverbezogener Befehl für Administratoren. Er zeigt privat die aktuelle Discord-Verbindung, Laufzeit, Gateway-Latenz und den zuletzt gemeldeten Zustand von 14 Systemen. **Refresh Status** aktualisiert dieselbe private Ansicht bis zu 15 Minuten lang. Andere Slash-Befehle bleiben erhalten.

Die laufende Release-Version wird nur aus einem Launcher-Bericht übernommen, der zu diesem Bot-Prozess und dessen tatsächlichem Elternprozess gehört. Ein fehlender oder veralteter Bericht wird nicht als bestätigte neue Version ausgegeben. Jeder Funktionsstatus hat einen eigenen Prüfzeitpunkt. Die Diagnose zeigt feste verständliche Hinweise statt Rohfehlern und liest keine Ticketinhalte, Formulare, Chattexte, Zugangsdaten oder privaten Dateien aus.

### Zusätzliche dauerhafte Daten

Die folgenden Daten liegen wie bisher unter `%LOCALAPPDATA%\PetCrackersBot`, außerhalb der wechselnden Bot-Versionen:

| System | Gespeicherte Daten |
| --- | --- |
| Member Hub | `member-hub.json`, `member-hub-panel.json`, `member-hub/forms/` |
| Support Desk | `support-desk.json`, `support-desk-panel.json`, `support-desk/` |
| Giveaways | `giveaways.json`, `giveaways-panel.json`, `giveaways/` |
| Game Codes | `game-codes.json`, `game-codes-panel.json`, `game-codes/` |
| Server Guard | `server-guard.json` mit Kanalbindung, Prüffällen und gespeicherten Moderationsabsichten |
| Game Stats | `game-stats.json`, `game-stats-panel.json`, `game-stats/forms/` |
| Server Health | `server-health.json`, `server-health/` |

Jedes Modul schreibt zusätzlich seinen technischen Status. Wiederherstellung und neue Einrichtung sind getrennt: Fehlende oder beschädigte Zustandsdateien werden nicht als Erlaubnis verstanden, fremde Rollen, Kanäle oder Nachrichten zu übernehmen. Private Vorgänge und ausstehende Aktionen können unabhängig von gelöschten öffentlichen Panels weiter abgeglichen werden. Es werden weiterhin ausschließlich die Standard-Intents **Guilds**, **GuildExpressions** und **GuildMessages** genutzt.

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
node scripts/build-release.cjs 2026.12.07.14
```

Danach Quellcode, neues Versionspaket, `bootstrap.json` und `latest.json` gemeinsam in einem Commit veröffentlichen. Gleiche Versionsnummern dürfen nicht mit anderen Inhalten überschrieben werden. Details stehen in `AGENTS.md`.

Der Updater prüft Größe, Dateipfade und Hashes, installiert Pakete anhand der Lockdatei ohne Installationsskripte und wartet auf eine echte Ready-Meldung des Bot-Prozesses. Ein Hash prüft die Konsistenz des Pakets; die Quelle wird über HTTPS und den festen GitHub-Repository-Pfad festgelegt.

## Prüfung

Die automatischen Prüfungen testen den Wechsel zwischen Bot-Versionen, fehlgeschlagene Starts, Rückkehr zur vorherigen Version und abgewiesene Pakete. Windows-PowerShell-Dateien werden zusätzlich auf Windows geprüft. Eine echte Anmeldung bei Discord benötigt den lokal gespeicherten Token und wird nicht in öffentlichen Tests ausgeführt.

Für `2026.12.07.13` wurden lokal **339 Tests erfolgreich ausgeführt**. Darunter sind native Discord-Komponenten und Formulare, private Kanalberechtigungen, Rollenänderungen während laufender Zuweisungen, verlorene API-Antworten, doppelte Klicks, Ablaufzeiten, Neustarts und die tatsächliche Ereignisweiterleitung des Bot-Einstiegs. Das Release-Paket enthält 34 geprüfte Bot-Dateien. Die GitHub-Actions-Prüfung führt dieselbe Suite zusätzlich unter Linux und Windows aus; ihr Ergebnis ist im jeweiligen [Workflow-Lauf](https://github.com/sw8tx/pet-crackers-discord-bot/actions) sichtbar.

Offizielle Dokumentation: [Discord-Aktivitäten](https://docs.discord.com/developers/events/gateway-events#activity-object), [Discord-Gateway-Intents](https://docs.discord.com/developers/events/gateway#list-of-intents), [Windows-Tokenverschlüsselung](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/convertfrom-securestring?view=powershell-5.1), [GitHub-Dateizugriff](https://docs.github.com/en/rest/repos/contents).

Referenzen für den Server-Ausbau: [Discord Components V2 und Formulare](https://docs.discord.com/developers/components/reference), [Discord-Rollen und Kanalberechtigungen](https://docs.discord.com/developers/topics/permissions), [native Auto Moderation](https://docs.discord.com/developers/resources/auto-moderation), [öffentliche Roblox-Games-Endpunkte](https://create.roblox.com/docs/cloud/reference/domains/games).
