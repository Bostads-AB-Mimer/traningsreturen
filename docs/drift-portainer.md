# Drift i Portainer

Så här körs Träningsreturen i Mimers Portainer-miljö: hur dev- och
produktionsmiljön är uppsatta, hur TLS-certifikatet hanteras och hur man
driftsätter. Båda miljöerna körs på <server> med samma compose-fil. Dev
använder filens standardvärden och prod skriver över dem med stackvariabler.

## Demomiljön i korthet

| | |
| --- | --- |
| Adress | <PUBLIC_URL> |
| Server | `<server>` (Docker standalone, hanteras i Portainer) |
| Stack | `traningsreturen-dev`, byggs från branchen `develop` |
| Compose-fil | [`docker-compose.portainer.yml`](../docker-compose.portainer.yml) |
| Inloggning | Mimers delade Keycloak `https://auth.dev.mimer.nu`, realm `onecore`, klient `traningsreturen-app` |
| Containrar | `backend` (Node), `frontend` (nginx + React) |
| Databas | Mimers centrala SQL Server `<DB_HOST>`, databas `traningsreturen-dev`, inloggning `<DB_USER>` |
| Volymer | `traningsreturen-certs` (TLS) |

```
webbläsare ──https :8443──▶ frontend (nginx, TLS) ──/api──▶ backend ──▶ SQL Server (<DB_HOST>)
     │                                                         │
     └──────── inloggning ──▶ auth.dev.mimer.nu ◀── JWKS ──────┘
```

- Port **8443** → nginx 443 (TLS). Port **8081** → nginx 80, som bara
  skickar vidare till `PUBLIC_URL`.
- Backend exponeras inte utanför Docker-nätverket.
- Databasen ligger på Mimers centrala SQL Server, som IT driftar och tar
  backup på. Bara godkända maskiner (<server>) släpps in. En databas och en
  SQL-inloggning per miljö, med `db_owner` på sin egen databas. Appen skapar
  och uppdaterar sina tabeller själv (migreringar) vid start.
- Portainer klonar repot och **bygger images på servern** vid varje
  redeploy (`pull_policy: build`). Inget container-register används.

### Brancher och miljöer

| Branch | Miljö | Stack |
| --- | --- | --- |
| `develop` | dev/demo, <PUBLIC_URL> | `traningsreturen-dev` |
| `main` | prod, https://traningsreturen.mimer.nu | `traningsreturen-prod` |

Nytt arbete mergas till `develop` och testas i dev. När det är klart för
produktion mergas `develop` till `main`, som taggas med versionsnumret.
Ingen pushar direkt till `main`.

### Varför HTTPS är ett krav

Inloggningsbiblioteket (keycloak-js) använder PKCE, som kräver
webbläsarens krypto-API. Det finns bara på HTTPS eller `localhost`. Över
vanlig http fungerar inte inloggningen alls.

## Uppsättning steg för steg

### 1. Git-källa (Portainer → Sources)

- Repository URL: `https://github.com/Bostads-AB-Mimer/traningsreturen.git`
- Authentication: **av**. Repot är publikt, så varken användarnamn eller
  token behövs.
- Om repot görs privat senare: slå på Authentication och använd en
  fine-grained personal access token med åtkomst till enbart detta repo
  (*Contents: Read-only*). Tokenen har ett utgångsdatum som måste bevakas.
- Portainer sparar listan över brancher när sourcen skapas. Om en ny branch
  inte syns: skriv in `refs/heads/<branch>` för hand, eller skapa sourcen på
  nytt.

### 2. TLS-certifikat

Certifikatet ligger i Docker-volymen `traningsreturen-certs`, som
frontend-containern monterar skrivskyddat på `/etc/nginx/certs`. Det
ligger aldrig i Git.

**Vad som behövs från IT:**
- Ett certifikat som täcker serverns namn (`<server>`). Mimer har ett
  wildcard-certifikat för `*.mimer.nu`, som täcker alla namn under domänen. Det ska vara i
  **PEM-format med hela kedjan** (servercertifikat + intermediate i samma fil).
- Privat nyckel **utan lösenord**, så att nginx kan starta utan att någon
  matar in något. Den skyddas i stället med filrättigheter (`chmod 600`).
- Port 8443 öppen i brandväggen.

**Filnamn i volymen (måste vara exakt dessa):**

| Fil | Innehåll | Börjar med |
| --- | --- | --- |
| `fullchain.pem` | certifikat + kedja (IT:s .CRT-fil) | `-----BEGIN CERTIFICATE-----` |
| `privkey.pem` | privat nyckel (IT:s .KEY-fil) | `-----BEGIN ... PRIVATE KEY-----` |

**Lägga in certifikatet (utan SSH-åtkomst till servern):**

1. Portainer → Volumes → **Add volume**: namn `traningsreturen-certs`,
   driver `local`. Behövs bara första gången.
2. Containers → **Add container**:
   - Name `cert-helper`, image `alpine`
   - Advanced → Command & logging → Command: `sleep infinity`
   - Volumes → map additional volume: container `/certs` → volym
     `traningsreturen-certs`
3. Öppna `cert-helper` → **Console** → Connect (`/bin/sh`).
4. Skriv `cat > /certs/fullchain.pem`, tryck Enter, klistra in hela
   .CRT-filen, tryck Enter och avsluta med **Ctrl+D**.
5. Gör likadant med nyckeln: `cat > /certs/privkey.pem`.
6. Kontrollera utan att skriva ut nyckeln:
   ```sh
   ls -l /certs
   grep -c BEGIN /certs/fullchain.pem /certs/privkey.pem   # ≥2 resp. 1
   head -1 /certs/fullchain.pem /certs/privkey.pem
   tail -1 /certs/fullchain.pem /certs/privkey.pem
   ```
   Kör aldrig `cat /certs/privkey.pem`.
7. Lås nyckeln: `chmod 600 /certs/privkey.pem`
8. Ta bort containern `cert-helper`. Volymen och filerna finns kvar.
   `cert-helper` behövs bara igen när certifikatet ska förnyas. Kontrollera
   att filerna finns via frontend-containern: Console → `/bin/sh` →
   `ls -l /etc/nginx/certs`.
9. **Radera certifikat- och nyckelfilerna från din dator**, töm
   papperskorgen och rensa urklippshistoriken (Win+V). Nyckeln har inget
   lösenord och får inte spridas.

### 3. Keycloak

På klienten `traningsreturen-app` i realmen `onecore`:

- Valid redirect URIs: `<PUBLIC_URL>/*`
- Valid post logout redirect URIs: `<PUBLIC_URL>/*`
- Web origins: `+` (följer redirect-URI:erna)

Roller (`employee`, `manager`, `admin`) och attribut-mappers är samma som
lokalt, se [README](../README.md#koppla-mot-mimers-befintliga-keycloak-ad).
Där beskrivs också klienten `traningsreturen-sync`, som hämtar alla anställda.

### 4. Stack (Portainer → Stacks → Add stack)

- Build method: **Repository**, source `traningsreturen`
- Name: `traningsreturen-dev`
- Reference: `refs/heads/develop`
- Compose path: `docker-compose.portainer.yml`
- Enable relative path volumes: av
- Environment variables: `DB_PASSWORD`, lösenordet till
  `<DB_USER>` (från IT). Övriga databasinställningar har
  dev-värdena som standard i compose-filen. Sätt även
  `KEYCLOAK_SYNC_CLIENT_SECRET` för att hämta alla anställda från Keycloak.
- **Deploy the stack**. Första bygget tar några minuter.

Efter en redeploy kan sidan ge **HTTP 502** i upp till någon minut, medan
backend kör migreringar. Ladda om sidan.

## Löpande drift

### Driftsätta en ny version

Pusha (eller merga) till `develop` och gör sedan **Stacks → traningsreturen-dev → Pull and
redeploy**. Images byggs om, och databasen påverkas bara av eventuella nya
migreringar.

### Förnya certifikatet

nginx läser certifikatet bara när containern startar.

1. Gör om steg 2–8 under [Lägga in certifikatet](#2-tls-certifikat).
   `cat >` skriver över de gamla filerna.
2. Starta om containern `traningsreturen-dev-frontend-1`
   (Containers → markera → Restart).
3. Kontrollera i webbläsaren (hänglåset → certifikat) att det nya
   utgångsdatumet syns.

Lägg in certifikatets utgångsdatum i kalendern med god marginal.

### Tömma data via SQL

Tömmer alla registreringar och användare men behåller aktivitetstyperna.
Användare skapas på nytt vid nästa inloggning, med roller från Keycloak.

Bara <server> släpps in till SQL-servern, så kör sqlcmd från en tillfällig
container där. Den som har åtkomst med SSMS kan köra samma SQL därifrån.

1. Containers → **Add container**: name `sql-helper`, image
   `mcr.microsoft.com/mssql/server:2022-latest` (innehåller sqlcmd),
   Command `sleep infinity` → Deploy.
2. `sql-helper` → **Console** → `/bin/bash` → Connect, och starta sqlcmd.
   `-I` behövs, eftersom `users` har ett filtrerat index som kräver
   `QUOTED_IDENTIFIER ON`. Utan `-P` frågar sqlcmd efter lösenordet, så att
   det inte syns i konsolen:
   ```sh
   /opt/mssql-tools18/bin/sqlcmd -C -I -S <DB_HOST> -U <DB_USER> -d traningsreturen-dev
   ```
3. Kör:
   ```sql
   SET XACT_ABORT ON;
   BEGIN TRANSACTION;
   DELETE FROM audit_log;
   DELETE FROM delegations;
   DELETE FROM corrections;
   DELETE FROM leave_requests;
   DELETE FROM workouts;
   -- DELETE FROM activity_types;  -- även aktivitetstyperna (admin måste då lägga in nya)
   UPDATE users SET manager_id = NULL, merged_into_user_id = NULL;
   DELETE FROM users;
   COMMIT;
   GO
   ```
   Om något steg misslyckas rullas allt tillbaka.
4. Kontrollera och avsluta:
   ```sql
   SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM workouts) AS workouts;
   GO
   exit
   ```
5. Ta bort containern `sql-helper`.

För prod: byt inloggning och databas mot prod-värdena.

Om databasen behöver återställas helt, så att även schemat skapas om, ber
man IT återläsa en backup eller tömma databasen. Migreringarna bygger upp
tabellerna igen vid nästa start.

### Felsökning

| Symptom | Trolig orsak |
| --- | --- |
| Sidan går inte att nå alls | Port 8443 är stängd i brandväggen, eller så kör frontend-containern inte |
| frontend startar inte / startar om hela tiden | Certifikatfilerna saknas, har fel namn, eller nyckeln matchar inte certifikatet. Se loggen för frontend |
| HTTP 502 | Backend startar fortfarande eller har kraschat. Se loggen för backend |
| Keycloak visar "Invalid redirect uri" | Adressen saknas på klienten i Keycloak |
| Inloggning lyckas men API-anrop ger 401 | Fel issuer/realm, eller frontend byggd mot en annan Keycloak än den backend validerar mot |
| API-anrop ger 401 efter ca 5 s, loggen visar `JWKSTimeout` | Backend når inte Keycloak. <server> får den publika adressen till `auth.mimer.nu`, som inte går att nå inifrån, och Mimers interna DNS går inte att nå från <server>. Därför pekar compose-filen `auth.mimer.nu` på <AUTH_MIMER_NU_IP> (`extra_hosts`, variabeln `AUTH_MIMER_NU_IP`). Om Keycloaks interna adress ändras måste variabeln ändras. Testa i backend-containern: `wget -qO- https://auth.mimer.nu/realms/onecore/protocol/openid-connect/certs` |
| "Failed to fetch" direkt efter inloggning, `/api/me` anropas aldrig | Keycloak-klienten saknar appens adress i **Web origins**, så webbläsaren får inte läsa tokensvaret (CORS). Lägg till t.ex. `https://traningsreturen.mimer.nu` |
| Backend startar om hela tiden, loggen visar `db.migrate` | Kommer inte åt SQL-servern: fel lösenord eller inloggning, <server> inte godkänd hos IT, eller krypterad anslutning krävs (sätt `DB_ENCRYPT=true`) |

Loggar: Portainer → Containers → klicka på containern → **Logs**.

## Produktionsmiljön

| | Dev | Prod |
| --- | --- | --- |
| Adress | <PUBLIC_URL> | https://traningsreturen.mimer.nu |
| Stack | `traningsreturen-dev` | `traningsreturen-prod` |
| Reference | `refs/heads/develop` | `refs/heads/main` |
| Keycloak | `auth.dev.mimer.nu`, realm `onecore` | `auth.mimer.nu`, realm `onecore` |
| Portar (https/http) | 8443 / 8081 | 443 / 80 |
| Databas | `traningsreturen-dev` | `traningsreturen-prod` (beställs) |
| SQL-inloggning | `<DB_USER>` | `<DB_USER>` (beställs) |
| Certifikat | `traningsreturen-certs` | samma volym (wildcard `*.mimer.nu`) |

Prod körs på <server>, och databasen ligger på samma centrala SQL Server
som dev. Prod-stacken använder port
443 och 80 på <server>, så ingen annan app på servern kan publicera dem.
Om fler appar behöver egna namn utan portnummer krävs en gemensam reverse
proxy. Appen är inte kritisk, men
databasen ingår i IT:s backup av SQL-servern. Alla med
åtkomst till Portainer kan hantera prod-stacken.

### Variabler

Sätts i prod-stackens **Environment variables**. Med **Advanced mode** kan
alla klistras in på en gång:

```
PUBLIC_URL=https://traningsreturen.mimer.nu
HTTPS_PORT=443
HTTP_PORT=80
KEYCLOAK_URL=https://auth.mimer.nu
KEYCLOAK_REALM=onecore
DB_NAME=traningsreturen-prod
DB_USER=<DB_USER>
DB_PASSWORD=<prod-inloggningens lösenord från IT>
KEYCLOAK_SYNC_CLIENT_SECRET=<hemligheten för klienten traningsreturen-sync i auth.mimer.nu>
```

Databasnamn och inloggning för prod är preliminära tills IT har skapat dem.

Resten räknas ut i compose-filen: `CORS_ORIGIN` och omdirigeringen från
http följer `PUBLIC_URL`, och `OIDC_ISSUER`/JWKS samt frontendens Keycloak
följer `KEYCLOAK_URL` + `KEYCLOAK_REALM`. Det som är lika i båda miljöerna
(`AUTH_MODE=oidc`, `SEED_DEMO_DATA=false`, klient-id med mera) ligger fast i
filen. Ytterligare variabler som kan sättas: `CERTS_VOLUME`, `DB_HOST`/`DB_PORT`
(standard `<DB_HOST>`/`1433`), `DB_ENCRYPT` och `DB_TRUST_SERVER_CERT`.

`PUBLIC_URL` ska skrivas exakt som webbläsaren visar adressen, utan
avslutande `/` och utan `:443` när standardporten används.

### Sätta upp prod första gången

1. **DNS och brandvägg (IT):** `traningsreturen.mimer.nu` måste finnas i
   **både intern och extern DNS** (Mimer har split DNS, och interna
   användare frågar <interna DNS-servrar>). Externt släpps **bara 443** (till <server>:443). Port 80 är
   okrypterad och öppnas inte utåt. Internt används 80 bara för att
   omdirigera till https. Servern behöver också kunna nå `auth.mimer.nu`, som från <server>
   blir den publika adressen. Det fungerar först när <server> har en extern
   adress (beställt hos leverantören i oktober 2026).
2. **Databas (IT):** databasen `traningsreturen-prod` och inloggningen
   `<DB_USER>` (`db_owner` på databasen) på <DB_HOST>.
3. **Release:** Testa i dev och merga `develop` till `main` (se
   [Ny release till prod](#ny-release-till-prod)).
4. **Keycloak (`auth.mimer.nu`, realm `onecore`):** klienten
   `traningsreturen-app` med redirect-URI och post logout redirect-URI
   `https://traningsreturen.mimer.nu/*`, web origins
   `https://traningsreturen.mimer.nu` (uttryckligen; `+` räckte inte i
   `auth.mimer.nu`), klientrollerna
   `employee`/`manager`/`admin` mappade från AD-grupper, och mappers för
   `jobTitle`, `officeLocation` och `managerId`, samt klienten
   `traningsreturen-sync` med rollen `view-users` (se
   [README](../README.md#koppla-mot-mimers-befintliga-keycloak-ad)).
5. **Stack:** Stacks → Add stack
   - Name: `traningsreturen-prod`
   - Repository, source `traningsreturen`, Reference `refs/heads/main`
   - Create a Webhook och polling: **av**. Prod uppdateras bara när någon
     gör *Pull and redeploy*.
   - Compose path: `docker-compose.portainer.yml`
   - Environment variables: enligt [Variabler](#variabler)
   - **Deploy the stack**
6. **Verifiera:** logga in med alla tre rollerna (de ska komma från
   AD-grupperna), registrera ett pass, ansök om och attestera ett uttag,
   kontrollera audit-loggen och att chefskopplingarna synkas från AD.
7. **Rensa testdata** med [SQL-metoden](#tömma-data-via-sql), med prod-inloggningen och
   prod-databasen.
8. **Gå live:** En admin lägger in aktivitetstyperna, beslut tas om
   `FEATURE_EXPIRY`, och de anställda får adressen. Konton skapas vid första
   inloggning.

### Ny release till prod

1. Testa i dev (`develop`).
2. **Se till att det finns en färsk backup av prod-databasen** (IT:s backup
   av SQL-servern). Migreringarna går bara framåt, så om man går tillbaka
   till en äldre version måste databasen också återläsas.
3. Merga till `main`, tagga nästa version och pusha:
   ```sh
   git switch main && git merge --ff-only develop
   git tag -a v1.1.0 -m "Release 1.1.0" && git push origin main v1.1.0
   git switch develop
   ```
4. Stacks → `traningsreturen-prod` → **Pull and redeploy**.

Taggen ändrar inte vad prod kör, men den visar vad som var driftsatt när
och används om man behöver gå tillbaka.

**Gå tillbaka till en tidigare version:** Ändra stackens Reference
tillfälligt till den förra taggen (t.ex. `refs/tags/v1.0.0`) → Pull and
redeploy, och återläs databasen om migreringar har körts. Rätta sedan på
`develop`, gör en ny release och byt tillbaka till `refs/heads/main`.

**Skydda `main`:** Slå på branch protection i GitHub (Settings → Branches),
så att ingen pushar direkt till `main` av misstag. Allt som hamnar på `main`
går till prod vid nästa redeploy.

### Kvar att göra

| Vad | Varför |
| --- | --- |
| Prod-databas och prod-inloggning | Beställs hos IT när dev fungerar mot den centrala SQL-servern |
| Ta bort de gamla SQL-volymerna | `traningsreturen-dev_mssql-data` och `traningsreturen-prod_mssql-data` används inte längre när stackarna har driftsatts om |
| Bevaka certifikatets utgångsdatum | Gäller båda miljöerna, eftersom de delar certifikat |
