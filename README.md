# HueDeck

Lokal styrning av Philips Hue som webbapp. Inga konton, inget moln: HueDeck pratar direkt med Hue-bryggan i ditt nätverk.

Allt ligger i en fil, `hue.js`, utan beroenden. Den startar en liten server med en webbapp gjord för telefonen:

- **Kort** överst. Varje kort kör en scen från bryggan, tänder ett rum i en vald färg och ljusstyrka eller släcker. Tryck för att köra.
- **Håll inne ett kort** för en meny: lägg till som genväg, redigera, ordna om eller ta bort.
- **Ordna om** som på iPhones hemskärm: håll inne och dra. Tryck på Klar när du är färdig.
- **Rum** längst ner som fadrar som scrollar i sidled. Dra uppåt och nedåt för ljusstyrka, tryck för att tända eller släcka. Tryck på rummets namn för scener och enskilda lampor.

Lägg gärna sidan på hemskärmen i Safari (Dela > Lägg till på hemskärmen), så öppnas den som en egen app.

## Krav

- Node 18 eller nyare
- En Hue-brygga i samma nätverk

## Kom igång

```bash
node hue.js
```

Öppna http://localhost:8080, tryck på den runda knappen på bryggan och klicka **Koppla** inom 30 sekunder.

Servern skriver också ut en adress som du kan öppna från telefonen på samma wifi.

Bryggans IP och nyckel sparas i `hue-config.json` bredvid skriptet. Filen ligger i `.gitignore` och ska inte checkas in, eftersom nyckeln ger full kontroll över bryggan.

Korten sparas i `huedeck-data.json`. Första gången skapas några kort automatiskt från bryggans scener.

### Inställningar

| Variabel | Standard | Beskrivning |
| --- | --- | --- |
| `PORT` | `8080` | Porten som servern lyssnar på |
| `HUE_IP` | hittas automatiskt | Bryggans IP, om den inte hittas via discovery.meethue.com |

```bash
HUE_IP=192.168.1.23 PORT=3000 node hue.js
```

## Snabbknappar via adress

Varje kort och scen kan köras med ett vanligt GET-anrop, vilket gör det enkelt att koppla till Genvägar på iPhone, en widget eller något annat. Håll inne ett kort och välj **Lägg till som genväg** så får du kortets adress och stegen.

| Adress | Vad den gör |
| --- | --- |
| `/kort/<id>` | Kör ett kort |
| `/scener` | Listar alla scener på bryggan, rum för rum |
| `/scen/sova` | Aktiverar scenen som heter Sova (stora och små bokstäver spelar ingen roll) |
| `/scen/sova?rum=Barnrummet` | Väljer rum om flera scener har samma namn |

### Genvägar på iPhone

1. Skapa en ny genväg med åtgärden som heter ungefär "Hämta innehållet i URL" (Get Contents of URL).
2. Ange `http://DIN-PI:8080/scen/sova`.
3. Lägg genvägen i Kontrollcenter, på låsskärmen eller som Tillbakatryck under Hjälpmedel > Touch.

## Köra som tjänst på en Raspberry Pi

Exempel på `/etc/systemd/system/huedeck.service`:

```ini
[Unit]
Description=HueDeck
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/home/pi/huedeck
ExecStart=/usr/bin/node hue.js
Restart=always
User=pi

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now huedeck
```

Ge gärna bryggan och Pi:n fasta IP-adresser i routern.

## API

Webbsidan använder de här endpointsen, som också går att anropa direkt:

| Metod | Adress | Beskrivning |
| --- | --- | --- |
| `GET` | `/api/status` | Om bryggan är kopplad |
| `POST` | `/api/pair` | Kopplar bryggan (tryck på knappen först) |
| `GET` | `/api/state` | Rum, lampor, scener och kort |
| `PUT` | `/api/cards` | Sparar alla kort i ordning, `{"cards":[...]}` |
| `POST` | `/api/cards/:id/run` | Kör ett sparat kort |
| `POST` | `/api/run` | Testkör ett kort som inte är sparat, `{"card":{...}}` |
| `PUT` | `/api/groups/:id` | Ändrar ett rum, till exempel `{"on":true,"bri":150}` eller `{"scene":"<id>"}` |
| `PUT` | `/api/lights/:id` | Ändrar en lampa |

Grupp `0` är alla lampor.

## Säkerhet

Sidan har ingen inloggning. Alla i samma nätverk kan styra lamporna. Exponera inte porten mot internet.
