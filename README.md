# Wetter

Web-App ohne Werbung: Vorhersage für 10 Tage, einzelne Stunden und Regenradar mit Schieberegler.

- `index.html`: Aufbau und Gestaltung
- `app.js`: Daten laden, auswerten und anzeigen
- `sw.js`: hält die App-Dateien für den Start ohne Netz bereit
- `leaflet.js`, `leaflet.css`: Kartenbibliothek [Leaflet 1.9.4](https://leafletjs.com/), BSD-2-Lizenz

## Daten

- Vorhersage, Radar und Warnungen: Deutscher Wetterdienst über [Bright Sky](https://brightsky.dev/)
- Karte: © GeoBasis-DE / [BKG](https://www.bkg.bund.de), CC BY 4.0
- Ortssuche: [Open-Meteo](https://open-meteo.com/), CC BY 4.0
