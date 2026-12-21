# HueDeck

**Ljuset hemma, ett tryck bort.**

HueDeck är en snabb webbapp för Philips Hue som körs på din egen dator eller Raspberry Pi. Den pratar direkt med Hue-bryggan i ditt nätverk, så det behövs inga konton och inget moln, och inga paket att installera.

<p align="center">
  <img src="docs/hem.png" width="260" alt="Startsidan med kort för scener och fadrar för varje rum">
  &nbsp;
  <img src="docs/meny.png" width="260" alt="Menyn som visas när man håller inne ett kort">
  &nbsp;
  <img src="docs/ordna-om.png" width="260" alt="Ordna om-läget där korten vickar och kan dras till en ny plats">
</p>

### Scener du når direkt

Startsidan är dina kort: Sova, Middag, Film eller vad du vill. Ett tryck och ljuset ändras. Ett kort är en scen eller släck, för ett rum, en zon eller hela hemmet. Scenkorten visar scenens färger, och kortet du senast tryckte på lyser så länge ljuset är som kortet ställde in det.

Gillar du hur det lyser just nu? Öppna rummet och spara läget som en ny scen på bryggan, direkt som ett kort.

### Bygg egna scener

I fliken Scener ligger dina scener överst som piller. Plus längst till höger gör en ny scen, och namnet ändrar du direkt i pillret. Håll inne en scen för att byta namn eller ta bort den. Allt sparas av sig självt. Under scenerna finns ett stort färghjul där hemmets lampor ligger som numrerade prickar, precis som i Hue-appen. Dra en lampa dit du vill ha den, eller växla till Vitt för toner från kallt till varmt. Under hjulet ligger hemmets lampor i en rad. Tryck på en lampa för att välja den i hjulet och ställa in ljusstyrka och av eller på. Håll inne en lampa för att byta namn på den eller flytta den till ett annat rum. Det du ändrar syns direkt på lamporna, och Ny scen utgår från hur det lyser just nu.

En scen gäller hela hemmet. På ett kort kan du ändå använda den för ett enskilt rum, och då ändras bara det rummets lampor.

<p align="center"><img src="docs/scener.png" width="260" alt="Scener-fliken med scener överst och lampor per rum"></p>

### Ordna som på hemskärmen

Håll inne ett kort för en meny där du kan redigera det, ta bort det eller göra det till en genväg. Håll inne och dra så börjar korten vicka, precis som apparna på iPhone, och du flyttar dem dit du vill. Kortet får rummets ikon.

### Scener som inte är låsta till ett rum

Välj rum och scen var för sig, så funkar Varm blomning lika bra i köket som i vardagsrummet. Kortet kan använda dina egna scener, HueDecks femton färdiga scener eller scenerna på bryggan. Om rummet har en egen scen med samma namn på bryggan körs den exakt som den sparades. Annars fördelas scenens färger över rummets lampor. Ljusstyrkan kan du låta scenen bestämma, eller låsa till till exempel 5 %.

### Alla rum längst ner

Varje rum och zon har en fader med en ikon efter rummets typ i Hue-appen: soffa för vardagsrum, gryta för kök och så vidare. Nivån räknas från lamporna, så zoner som överlappar följer varandra: släcker du hela hemmet går alla zoner till noll. Lampor som inte nås syns direkt under rummets namn. Dra uppåt och nedåt för ljusstyrkan, tryck för att tända eller släcka, och scrolla i sidled när du har många rum. Tryck på rummets namn för dess scener och lampor.

Håll inne ett rum för samma sorts meny som korten har: gör rummet till en genväg som tänder och släcker, eller ordna om rummen.

<p align="center">
  <img src="docs/redigera.png" width="260" alt="Redigera ett kort med namn, rum, ljusstyrka och färg">
  &nbsp;
  <img src="docs/rum.png" width="260" alt="Ett rum med scener och enskilda lampor">
  &nbsp;
  <img src="docs/rum-meny.png" width="260" alt="Menyn för ett rum, med genväg och omordning">
</p>

### Från låsskärmen, utan att öppna appen

Gör vilket kort som helst till en genväg på iPhone. Lägg den i Kontrollcenter, på låsskärmen, eller knacka två gånger på telefonens baksida för att släcka i barnrummet utan att ens titta.

### Känns som en app

Lägg sidan på hemskärmen i Safari (Dela > Lägg till på hemskärmen), så öppnas den i helskärm som en egen app.

*Skärmbilderna är tagna mot en testbrygga med exempeldata.*

## Filer

| Fil | Innehåll |
| --- | --- |
| `hue.js` | Servern: pratar med bryggan, sparar kort och serverar webbappen |
| `public/index.html`, `public/style.css`, `public/app.js` | Webbappen |
| `scenes.js` | De färdiga scenerna, färger och hur en scen körs i ett rum |
| `public/icons.js` | Ikonerna, från [Lucide](https://lucide.dev) (ISC-licens) |
| `deploy/` | Installation och automatisk uppdatering på en Raspberry Pi |
| `demo/fake-bridge.js` | Låtsasbryggan för demoläget |

Allt är vanlig JavaScript utan byggsteg, så det är bara att ändra och ladda om.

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

Korten och dina egna scener sparas i `huedeck-data.json`. Första gången skapas några kort automatiskt från bryggans scener.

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
| `/rum/<id>` | Tänder rummet om det är släckt, annars släcks det |
| `/scener` | Listar alla scener på bryggan, rum för rum |
| `/scen/sova` | Aktiverar scenen som heter Sova (stora och små bokstäver spelar ingen roll) |
| `/scen/sova?rum=Barnrummet` | Väljer rum om flera scener har samma namn |

### Genvägar på iPhone

1. Skapa en ny genväg med åtgärden som heter ungefär "Hämta innehållet i URL" (Get Contents of URL).
2. Ange `http://DIN-PI:8080/scen/sova`.
3. Lägg genvägen i Kontrollcenter, på låsskärmen eller som Tillbakatryck under Hjälpmedel > Touch.

## Raspberry Pi med automatisk deploy

Klona repot på Pi:n och kör installationen en gång:

```bash
git clone https://github.com/MrYakobo/huedeck
cd huedeck
sudo ./deploy/install.sh
```

Skriptet gör två saker:

1. Skapar tjänsten `huedeck`, som startar HueDeck när Pi:n startar. Finns tjänsten redan lämnas den orörd.
2. Skapar timern `huedeck-update`, som varje minut kollar om något nytt har pushats till `main`. Finns det något hämtar den det och startar om HueDeck. Annars händer ingenting.

Pi:n behöver inte vara nåbar utifrån: den hämtar själv från GitHub. Har någon ändrat filer direkt på Pi:n så att de krockar avbryts uppdateringen, och HueDeck fortsätter köra som innan.

| Gör så här | Kommando |
| --- | --- |
| Se vad som har hänt | `journalctl -u huedeck-update -n 20` |
| Uppdatera direkt | `sudo systemctl start huedeck-update` |
| Kolla mer sällan | `sudo INTERVAL=5min ./deploy/install.sh` |
| Stäng av automatisk deploy | `sudo systemctl disable --now huedeck-update.timer` |

Ge gärna bryggan och Pi:n fasta IP-adresser i routern.

## Utveckla lokalt med demoläge

Du behöver ingen brygga för att jobba på appen:

```bash
npm run dev
```

Det startar HueDeck på http://localhost:8080 mot en låtsasbrygga med sju rum, lampor och scener. Allt du gör i appen ändrar låtsasbryggan, så fadrar, scener och kort beter sig som på riktigt. Servern startar om av sig själv när `hue.js` ändras, och ändringar i `public/` syns när du laddar om sidan. Korten i demoläget sparas i `huedeck-demo.json`, skilt från de riktiga.

Utan npm: `node hue.js --demo`.

## API

Webbsidan använder de här endpointsen, som också går att anropa direkt:

| Metod | Adress | Beskrivning |
| --- | --- | --- |
| `GET` | `/api/status` | Om bryggan är kopplad |
| `POST` | `/api/pair` | Kopplar bryggan (tryck på knappen först) |
| `GET` | `/api/state` | Rum, lampor, scener, kort, aktiva kort och färger |
| `POST` | `/api/scenes` | Sparar rummets nuvarande ljus som en ny scen, `{"group":"1","name":"Min kväll"}` |
| `GET` | `/api/library` | Alla scener att välja bland: egna, färdiga och bryggans |
| `PUT` | `/api/lamps/:id` | Byter namn på en lampa och flyttar den till ett annat rum, `{"name":"Bokhyllan","room":"2"}` |
| `GET` | `/api/hscenes` | Dina egna scener |
| `GET` | `/api/hscenes/snapshot` | Hur alla lampor lyser just nu, som en scen |
| `PUT` | `/api/hscenes` | Sparar en egen scen, `{"name":"Kväll","lights":{"1":{"on":true,"bri":180,"hex":"#ff9a76"}}}` |
| `DELETE` | `/api/hscenes/:id` | Tar bort en egen scen |
| `PUT` | `/api/cards` | Sparar alla kort i ordning, `{"cards":[...]}` |
| `PUT` | `/api/rooms` | Sparar rummens ordning, `{"order":["1","3"]}` |
| `POST` | `/api/cards/:id/run` | Kör ett sparat kort |
| `POST` | `/api/run` | Testkör ett kort som inte är sparat, `{"card":{"kind":"scene","group":"1","scene":"p:blomning"}}` |
| `PUT` | `/api/groups/:id` | Ändrar ett rum, till exempel `{"on":true,"bri":150}` eller `{"scene":"<id>"}` |
| `PUT` | `/api/lights/:id` | Ändrar en lampa |

Grupp `0` är alla lampor.

## Säkerhet

Sidan har ingen inloggning. Alla i samma nätverk kan styra lamporna. Exponera inte porten mot internet.
