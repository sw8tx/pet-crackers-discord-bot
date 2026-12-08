# Pet Crackers: Dauerbetrieb und aktuelle Grenzen

Stand: 8. Dezember 2026. Diese Anleitung beschreibt den geprüften Projektcode. Der Nutzer bestätigte inzwischen, dass der Windows-Rechner ausgeschaltet oder im Standby ist. Eine laufende Windows-Instanz wurde nicht direkt beobachtet.

## Was bereits überwacht wird

Der Launcher bereitet neue Bot-Pakete vor, startet sie und wartet auf die Bereitschaftsbestätigung. Fehlgeschlagene Starts führen zur Wiederherstellung der vorherigen Version. Er startet sein abgestürztes Bot-Kind erneut. Der Bot überwacht die tatsächlichen Discord-Shards und meldet Verbindungsunterbrechung beziehungsweise Wiederverbindung. Bei regulärem Stopp oder Verlust der Launcher-Prozessverbindung nimmt er keine neue Arbeit an und lässt gespeicherte Vorgänge innerhalb seiner begrenzten Abschlussphase auslaufen. Dauerhaft angenommene Aufträge werden nach dem Neustart weiterbearbeitet.

## Was für einen echten 24/7-Nachweis noch fehlt

- Der Windows-Rechner muss eingeschaltet, angemeldet, wach und mit dem Internet verbunden sein. Ein lokaler Bot kann bei ausgeschaltetem oder schlafendem Rechner nicht online bleiben.
- Der vorhandene Installer legt eine Benutzer-Startup-Verknüpfung an. Sie startet nach der Windows-Anmeldung, nicht vor der Anmeldung als Dienst.
- Start.ps1 überwacht keinen wiederholten Absturz des Launcher-Prozesses. Für diesen äußeren Prozess gibt es noch keinen unabhängigen Windows-Dienst oder Scheduler-Neustart.
- Nach einem harten Launcher-Abbruch kann ein sofort gestarteter Ersatzlauncher dessen PID-Sperre übernehmen, während das vorherige Bot-Kind noch seine maximal fünf Sekunden dauernde Abschlussphase ausführt. Das wurde mit isolierten synthetischen Testprozessen reproduziert, nicht auf dem Nutzergerät. Ein späterer äußerer Supervisor muss auch diese Grenze berücksichtigen.
- Änderungen an updater.cjs und den Windows-Startdateien werden nicht als normale Bot-Pakete ausgeliefert. Sie benötigen eine getrennte Aktualisierung des Launchers. Der vorhandene gespeicherte Discord-Token darf dabei nicht gelöscht werden.

## Konkrete Übernahmeprüfung am Gerät

1. Den bestehenden Start- und Statusweg des installierten Launchers verwenden. Keinen zweiten Launcher parallel aus einem anderen Verzeichnis starten.
2. In Discord als Administrator /server-status öffnen. Die angezeigte laufende Paketversion mit latest.json vergleichen. Versionen ab der neuen eingebetteten Release-Identität lesen diese direkt aus dem gestarteten Paket.
3. Discord-Verbindung, anstehende Wiederherstellung und Setup Checks prüfen. Ein veröffentlichtes Paket oder grüner CI-Lauf ist noch kein Beleg dafür, dass der Rechner dieses Paket bereits gestartet hat.
4. Die vorhandene Benutzer-Startup-Verknüpfung nach einer Windows-Anmeldung prüfen. Ein Betrieb ohne Anmeldung benötigt eine gesondert implementierte und geprüfte Betriebsform.
5. Für einen späteren äußeren Supervisor echte Windows-Prüfungen vorsehen: Launcher-Hardcrash, Neustart ohne doppelte Bot-Kinder, Token-Wiederverwendung, neue Version, Rollback und reguläres Stoppsignal. Erst danach dessen automatische Aktivierung behaupten.

## Kostenloses Hosting in Vorbereitung

Der Nutzer hat Railway verbunden und den Free-Tarif gewählt. Ein privates Projekt mit einem Bot-Dienst und 500 MB dauerhaftem Speicher ist angelegt; eine einzelne Instanz mit 0,5 GB Arbeitsspeicher und 1 vCPU ist eingestellt. Der Bot wurde dort noch nicht gestartet. Für die sichere Übernahme fehlen die vorhandenen Windows-Daten und der bestehende Token über eine getrennte geheime Variable. Vor dem Cloud-Start muss der Windows-Autostart deaktiviert und sein Prozessende bestätigt werden. Der vollständige Ablauf steht in [RAILWAY.md](RAILWAY.md).

Der aktuelle Free-Tarif enthält monatliches Nutzungsguthaben. Ist es aufgebraucht, stoppt der Dienst. Eine aktive Discord-Verbindung kann das Einschlafen bei Inaktivität verhindern; ein unbegrenzter 24/7-Betrieb ist damit noch nicht nachgewiesen. Reale Auslastung und ein kontrollierter Neustart mit erhaltenen Daten müssen nach dem Umzug geprüft werden. [Offizielle Free-Dokumentation](https://docs.railway.com/pricing/free-plan)

Es wurden keine Zugangsdaten geändert und keine Gerätezugriffe angenommen. Angelegte Hosting-Ressourcen sind noch kein Beleg für einen online verbundenen Bot.
