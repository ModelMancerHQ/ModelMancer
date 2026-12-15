// Example messages with what they must be read as: the permanent test set of messages.test.ts.
// All are our own, in English and German. One message a line. Found one that is read wrongly? Add it
// to its list here first, see the test fail, then change the rule.

const list = (text: string): string[] => text.trim().split('\n')

/** Work, however short or politely asked: never at low effort. */
export const WORK = list(`
can you allow users to upload avatars
can you speed up the dashboard
can you get the login working on mobile?
can you do the settings page
can you convert 5 components to TypeScript
what would it take to support multiple tenants
how can I scale postgres to 10 TB
are there any race windows in the queue
can you show me a dashboard of sales per region
can you show me a page with live prices
can you show me a working login form
could you show me a prototype of the onboarding
can you tell me how to restructure the billing module
can you tell me what breaks when two users edit at once
can you tell me how auth works here
can you show me how to add offline mode
can you remind me to rotate keys and set up a cron for it
can you tell me if the parser handles nested quotes
can I have a dark theme
can I get a CSV export of orders
can I see totals per month in the header
can I log in with Google on the new page
can I get a new landing page with pricing
is there a race in worker shutdown
is there any way users could bypass login
is it normal that checkout takes 8 seconds
is this thread safe
are sessions invalidated on logout
are there edge cases in date parsing
does anything leak when a socket closes
does login work with expired cookies
do you see any holes in auth.ts
do you see anything odd in checkout
do you want to take a stab at pagination
do i need to lock rows when two workers pull jobs
do they share state between requests
did you test it with empty input
did we cover nulls
did something break in checkout yesterday
which parts need rework before launch
which endpoints lack auth checks
which queries run on every page load
which library fits a realtime whiteboard
which database fits 10 million rows per day
who can read other users' invoices
when can two jobs run at once
where do we lose money
where could this deadlock
where is state shared between workers
where does data get lost on restart
how do i build a rate limiter in Go
how do i shard postgres
how do i implement OAuth with PKCE
how do i write a parser for markdown
how do you structure a monorepo with three apps
how does retry work when a job dies halfway
how does React reconcile keyed lists
how many places assume UTC
how many users can the server take
how long would a rewrite to Rust take
how big is the blast radius of removing users.email
what needs to change to go multi-region
what remains to be done for launch
what breaks with node 24
what about dark mode
what happens on double click
what makes checkout hang
what blocks the render
what is missing for GDPR
what's left for v1
what's eating memory
what else could go wrong
what do you see in the profile
what does a clean data model for bookings look like
what is a good schema for recurring events
what is needed for SSO
what tests are we lacking
which is faster for joins here
run the tests and resolve any failures
run the tests and refactor the parser
run the tests and debug failures
run the tests and get them green
run the build and solve the type errors
run the build and release it
build the app and show a dashboard with charts of sales per region
run the tests & fix
run the tests, fix what breaks
run the tests fix failures
run the tests - solve failures
run the tests (resolve failures)
run the tests / resolve failures
run the tests resolve all failures
run the tests for the new parser after rewriting it
run the tests plus refactor
run the tests and tell me what fails, solve it
run the tests and tell me what fails and solve it
run the tests and tell me how to solve the failures
run the tests and tell me why login fails
run the tests and report what you would do about flakiness
run the tests and show me how we could get to 100% coverage
run the tests and show me a plan
run the tests and show me what to refactor
run the tests and tell me which modules need a redesign
run the tests and give me a patch
run the tests and give me a detailed analysis of every failure
run the tests and report back with a solution
run the tests and report results once they are all green
run the tests again after solving the timeouts
run the full end to end suite across all services
build the app from the mockups in design.png
build the app like Figma shows
build the app described in SPEC.md
build the app for iOS and Android
build the app for tracking workouts
build the project in Rust instead
build the project from scratch
build the code for uploads
build an app
build the app
compile the code into a single binary with no dependencies
run the migration tests against prod
run a load test with 10k users
run the checks needed for SOC2
run all the tests in random order 50 times
write a message queue
write a note taking tool
write a text editor
write a text adventure
write a reply bot
write a reminder system
write a reminder service for appointments
write an email parser
write an email with our new pricing and terms to all customers
write a message to the team about the outage
write an email about the layoffs
draft an email that resigns from my job
translate the contract to German
translate everything to French
translate it into idiomatic Rust
translate all labels
translate from Python to Go
shorten the startup
shorten the pipeline
shorten the checkout to one step
shorten the build
proofread the thesis
reply to the customer complaint about double charges
reply to the auditor
convert 3 pages to server components
convert 12 endpoints to async
convert 5 classes to hooks
convert 100 px to rem in all files
convert 10 files to typescript
convert 3 days to business days across the calendar
convert 5 m to a config value
convert 20 C files to Rust
convert 20 C to Rust
convert 3 C to zig
convert 2 K to Kotlin
kannst du den Login auf dem Handy zum Laufen bringen
kannst du die Einstellungsseite machen
kannst du das Dashboard schneller machen
kannst du mir eine Seite mit Live-Preisen zeigen
kannst du mir zeigen wie man Offline-Modus einbaut
kannst du Nutzern erlauben Bilder hochzuladen
kannst du dich um den Export kümmern
können wir auf GraphQL wechseln
lass die Tests laufen und behebe die Fehler
lass die Tests laufen und löse alle Fehler
lass die Tests laufen und kümmere dich um die Fehler
führ die Tests aus und räum danach auf
führ die Tests aus und mach sie grün
lass die Tests laufen, dann bring sie in Ordnung
lass die Tests laufen und sag mir wie man es löst
baue die App
baue eine App für Trainingspläne
bau die App aus dem Mockup
bau das Projekt in Rust
welche Teile müssen vor dem Start überarbeitet werden
welche Endpunkte haben keine Prüfung
wo verlieren wir Daten beim Neustart
wo geht Speicher verloren
wer kann fremde Rechnungen sehen
wie lange dauert ein Umbau auf Rust
wie viele Stellen nehmen UTC an
wann können zwei Jobs gleichzeitig laufen
was ist nötig für SSO
was ist ein gutes Schema für Serientermine
was ist noch zu tun
was ist hier los
wo klemmt es
schreib eine Nachricht an alle Kunden wegen der Datenpanne
schreib einen Text Editor
übersetze den Parser nach Rust
übersetze alles ins Französische
ist es möglich dass Nutzer sich mit Google anmelden
ist der Login barrierefrei
gibt es Wettläufe in der Warteschlange
commit and open a PR
commit this with a proper split into logical commits
commit and push and deploy
commit the parser rewrite
commit, then start on billing
push it further
push to production
push notifications
push the design a bit
format the code and tidy the imports
format it as a table with totals
format the dates in German
show me the log of failed payments
show me the latest commits that touched auth and what they broke
git diff main and review it
git status, then finish the merge
git log and find who broke search
git bisect the crash
write a commit message convention
write a commit message generator
write a good commit message hook
make a commit message linter
run the linter and fix
run the linter rules migration
run prettier on src and commit
run the formatter then refactor
run the type check and correct types
run the tests in src/api and get rid of the flaky ones
run the tests in src/api, they must be green
run the tests for src/api and src/web and unify them
run the tests --watch and fix as you go
run the tests until they pass
run all the tests and tell me what fails and why
run all tests and tell me what fails, with causes
run the tests and tell me what breaks if we drop node 18
run the tests and tell me if they cover billing
run the tests and tell me whether it is ready to ship
run the tests and say how it went, then clean up
run the tests and show me the failures sorted by root cause
run the suite of migrations
run the build pipeline on arm
run the full build and shrink the bundle
run the build and give me results under 200 kB
run go tests and port them to rust
run the checks for a release
run the checks from the audit list
run the api build in docker
run the web tests in Safari
rerun the tests with more memory
rerun the tests after bumping react
execute the tests and write missing ones
execute the plan
execute the checks in docs/plan.md
run the checks in docs/security-audit.md
run the tests in docs/manual-test-plan.md
run the tests described in notes/qa.md
convert 5 minutes to seconds everywhere
convert 10 px to rem in styles.css
convert 16 px to rem across the app
convert 3 m to an enum
convert 1 b to c
convert 2 days to hours in the scheduler
convert 100 usd to eur with live rates
can you convert 7 f to c functions
lass die Tests laufen und repariere was rot ist
lass die Tests laufen und schau warum der Login hakt
lass alle Tests laufen und sorge für grün
lass die Tests laufen und erklär mir die Fehler
führ die Tests aus, danach Release bauen
führ die Migration aus
führe alle Tests aus und verbessere die Abdeckung
mach einen Commit und deploye
commit und dann weiter mit dem Export
committe das und fang mit Teams an
push das und bau die Suche
formatier den Code und räum auf
zeig mir den Log der Zahlungen
zeig mir die letzten Commits und was sie kaputt gemacht haben
hallo, der Login ist kaputt
hey there, search is down
hi claude, build me a game
guten Morgen, weiter mit dem Export
`)

/** A complaint or a wish behind a thank-you: never at low effort. */
export const AFTER_PRAISE = list(`
awesome, could we get live updates through websockets
thanks. I also need an export to Excel
great, now nothing loads
works, only not on Safari
thanks, crash is fixed but the list is still wrong
great. the export gives me last year's numbers
nice, the login loops forever now
thanks, the page is blank
thanks, page is blank
great, blank page
great, white screen now
thanks. the app hangs when I click save
thanks, it hangs
nice try, that made it worse
nice, made it worse
great, it got worse
thanks for nothing, it deleted my changes
great, now I can't log in
great, can't log in anymore
great, login is gone
thanks, my changes are gone
perfect, the button is gone now
nice, the sidebar is gone
works on my machine but not in CI
works now but the second tab is gone
works locally, red in CI
great, the errors are gone but now the page is empty
nice, the header overlaps the logo
nice, same for orders
nice. same for the settings page
great, what about the mobile layout
great, mobile next
great, dark mode next
perfect, dark mode too
great, also a dark mode
great, next: permissions for teams
great, and the same for invoices
super, next the invoices
perfect, and for teams as well
ok great, now the backend
great, backend now
great, on to the backend
thanks, the total is 3 cents too high
great, totals are 3 cents too high
thanks, off by one day
great, dates shifted by a day
great, it scrolls the whole page
nice, text is cut off
nice, too small on mobile
great, bigger please
nice, less padding please
thanks, how does the retry logic decide when to give up
excellent question, what do you think we should do
great, I want the same in the admin area with permissions
great work, the next thing I need is a permissions system for teams
thanks! can we also get it to work with Firefox
thanks, one more thing: users want to filter by date range
great, users want filters
great, 2 tests red
great, 3 tests fail
thanks, build is red
works, half of it
works once, then hangs
works only once
works only in Chrome
works sometimes
works until I reload
works except on iPad
works, but slowly
works but slow
nice but ugly
perfect except the footer
great except mobile
thanks but no
thanks but wrong file
great, wrong file though
thanks, wrong
excellent, all data lost
awesome, 500 error
great, error 500
great, now an error
nice, error on save
nice, an error when saving
thanks, now I get an error on save
great, getting errors
super, jetzt geht der Login nicht mehr
danke, aber die Summe stimmt nicht
danke, die Summe ist falsch
super, aber der Button fehlt noch
super, der Button fehlt
super, der Button ist weg
super, Seite ist leer
danke, jetzt ist alles weg
danke, Login geht nicht
super, jetzt noch Dark Mode
super, jetzt das Backend
super, das Gleiche für Rechnungen
super, und auf dem Handy?
danke, ich brauche noch einen Export nach Excel
danke, ich hätte gern noch Filter
super, können wir das auch für Teams haben
passt nicht
passt so nicht
passt, aber zu klein
passt, weiter mit dem Backend
perfekt, als nächstes die Rechte für Teams
danke, es hängt beim Speichern
toll, jetzt hängt es
danke, es ist langsamer geworden
danke, funktioniert nur in Chrome
great, that works in dev
thanks, that works for admins
thanks, that fixed it for Chrome
great, that helped a bit
nice, this looks good on desktop
super, this looks right in light mode
thanks, works now in staging
great, works well for one user
perfect, now perfect the footer
great job on the header, the footer needs love
good work, half the rows are duplicated
nice work, rows are duplicated
awesome, rows come twice
thanks, prices show as NaN
great, prices are NaN
super, Preise sind doppelt
danke, Preise stehen auf NaN
super, sieht gut aus bis auf den Fuß
super, sieht gut aus, nur der Fuß ist schief
danke, das war's noch nicht
danke, das war nix
danke, das war falsch
super gemacht, leider ruckelt es
danke, ruckelt aber
super, ab jetzt auf Englisch
danke, mach es grün
danke, mach es größer
perfekt, und Filter dazu
perfekt, Filter dazu
super, zweite Seite genauso
perfect, again for invoices
thanks, again please
thanks again, the modal sticks
thanks, for now leave it
that's great, push further
ok perfect, onto search
ok thanks, search is down
ok thanks, the modal sticks
yes great, the modal sticks
ok great, modal sticks
okay super, Suche ist tot
yes perfect, search too
yes nice, same on tablet
ok cool, the modal sticks
ok thanks, it flickers
ok great, it flickers
yep works, flickers though
great, and search
great and search
nice and slow
thanks and now search
thanks you broke it
perfect you and me
works, works, then dies
great?
great???
thanks, right?
great 👎
great 😡
thanks 🙃
nice one, search now
super nice, search now
thanks, that's it for login, search now
great, that's all wrong
great, that it crashed is odd
works great, looks bad
works fine, looks off
works perfectly on my box
`)

/** Short orders that carry on with something: never at low effort after a task or a plan. */
export const ORDERS = list(`
build it like that
then set it up
put it in
use that instead
try it
and for teams
now for mobile
with postgres
the second one
option 2
2
the first
all of them
both
yes
ok
sure
yes please
go for the second option
add it to the project
do the same in our app
same for orders
in our app too
run it
build it
build the app
build the project
run the tests and fix them
let's use redis streams
is it possible in our app too
can I have that in our app
can I have that too
how do I add it
where do I put it
what about ours
which one do you pick
does it work for us
continue
weiter
mach das
bau das ein
mach es so
dann nimm das
und bei uns
ja
ja bitte
die zweite
setz das um
`)

/** Steps that take no thought: low effort. */
export const ROUTINE = list(`
commit and push
write a commit message
git status
show me the last 5 commits
run the tests
run the tests again
run npm test
run the unit tests in src/api and tell me what fails
run the tests and tell me the results
run the tests and show me the failures
run the linter
run the type check
run the build in build.gradle.kts
convert 20 C to F
convert 5 miles to km
how long will it take
wie lange dauert das noch
lass die Tests laufen
lass bitte alle Tests laufen
führ die Tests aus
führe die Unit-Tests nochmal aus
Tests laufen lassen
lass den Linter laufen
lass die Tests laufen und sag mir das Ergebnis
führ die Tests aus und zeig mir die Fehler
`)

/** Nothing but thanks: low effort, and the task before it went well. */
export const THANKS = list(`
thanks
thanks!
thank you so much!
great
perfect
great job
great, that works
perfect, looks good
great, that is all
nice work
thanks!!! 🎉
perfect ❤️
danke
super, danke dir
super, sieht gut aus
danke, das war's
`)

/** Praise that says more, with nothing left to do: the task before it went well. */
export const PRAISE = list(`
thanks!
great job, thank you so much
thanks, that works, no errors any more
thanks, no more wrong totals
thanks, not broken any more
great, it isn't slow any more
super, danke dir
nice, the error message is clear
great, error handling looks good
thanks, the crash is gone
great, nothing to add
great, nothing else
perfect, nothing more for today
thanks, nothing missing
nice, nothing broke
great, nothing broken
great, all green, nothing failed
thanks, that's all I wanted
thanks, not bad
nice, not bad at all
great, it still works
great, still works on my machine
perfect, still fast
thanks, it still looks good
great, it doesn't crash now
great, doesn't flicker now
thanks, it doesn't hang now
thanks, no problem
great, the missing button is back
thanks, the broken link works now
great, the slow query is fast now
thanks, only took a minute
great, only one file changed
wow nice, exactly what I wanted
thanks, all tests pass
perfect, 0 failed
thanks, the failing test passes now
thanks, I like it
great, I really like it
perfect, I would like to thank you
great, we needed that
super, läuft wieder
super, kein Fehler mehr
danke, nichts mehr kaputt
danke, der Fehler ist weg
super, sieht gut aus
danke, gefällt mir
danke, das war nicht leicht
perfekt, nicht mehr langsam
super, funktioniert jetzt
danke, passt alles
danke, nichts weiter
super, immer noch schnell
great, we want for nothing
thanks, I want to thank the team
great, I need nothing else
perfect, we need no more changes
thanks, I need to go now
great, I want to sleep now
great, we can ship it tomorrow
perfect, will it be live today
thanks, you can stop now
great, you could be proud
thanks, what a relief
nice, not there yesterday
great, not in the way any more
great, missing piece found
great, empty state looks lovely
perfect, empty list looks right
thanks, wrong tab on my side
nice, slow start but good finish
nice, broken builds are history
great, it won't show up again
thanks, doesn't show the banner now
great, it doesn't open twice now
great, doesn't run on every keypress now
thanks, not working on it today
great, nothing happens twice now
perfect, nothing changed for users
nice, nothing shows in the console
ok great, see you tomorrow
ok thanks, bye
ok perfect, I am happy
ok thanks, have a good day
yes great, love it
okay super, bis morgen
ok super, schönen Abend
super, will morgen weitermachen
danke, ich brauche nichts mehr
super, nicht schlecht
danke, nicht nötig
super, läuft nicht mehr heiß
danke dir vielmals
thanks a ton
thx
ty
cheers
thanks!!! 🎉
perfect ❤️
`)

/** German requests with the same in English: both are read alike. */
export const PAIRS: [
  'thanks, everything is fine except search',
  'great, everything works but slow',
  'thanks, it runs fine for 5 minutes',
  'great, the crash is gone but the list is empty',
  'super, läuft, aber nur lokal',
  'danke, der Fehler ist weg, dafür fehlt jetzt der Button',
  'great, no more errors, no more data either',
  'nice, it looks good but the tests fail',
  'danke, geht immer noch nicht',
  'thanks, it works, can you also add a filter',
  'cheers, the date is off by one',
  'thx, page is blank',
de: string, en: string][] = [
  ["ja mach das","yes, do that"],
  ["geht immer noch nicht","it still doesn't work"],
  ["nein, falsch","no, that's wrong"],
  ["Fix den Null-Pointer in der UserService.getProfile Methode","Fix the null pointer in the UserService.getProfile method"],
  ["Benenne die Variable tmp in userCount um","Rename the variable tmp to userCount"],
  ["Schreib Unit Tests fuer die Funktion calculateTax","Write unit tests for the calculateTax function"],
  ["warum ist die Query so langsam?","why is the query so slow?"],
  ["mach bitte ein Review von meinem letzten Commit","please review my last commit"],
  ["Migriere das Projekt von JavaScript zu TypeScript, aber Schritt fuer Schritt","Migrate the project from JavaScript to TypeScript, but step by step"],
  ["ok","ok"],
  ["Deploy das bitte auf staging","Please deploy this to staging"],
  ["schreib eine Doku fuer die REST API, mit Beispielen","write documentation for the REST API, with examples"],
  ["Refactor die Klasse OrderManager, die ist viel zu gross","Refactor the OrderManager class, it's way too big"],
  ["mach das mal async","make that async for me"],
  ["Setz mir morgen um 10 Uhr einen Termin mit dem Designteam in den Kalender","Put an appointment with the design team in my calendar for tomorrow at 10"],
  ["Fass mir den Vertrag in drei Saetzen zusammen","Summarize the contract for me in three sentences"],
  ["Erstell eine Rechnung fuer Kunde Mueller, 12 Stunden a 95 Euro","Create an invoice for customer Mueller, 12 hours at 95 euros"],
  ["wo wird diese Funktion ueberall aufgerufen?","where is this function called from?"],
  ["Log mal den Wert von response.status vor dem Return","Log the value of response.status before the return"],
  ["Lass alle Tests laufen und sag mir, was rot ist","Run all the tests and tell me what's red"],
  ["Warte, erst ein Backup der Datenbank machen","Wait, make a backup of the database first"],
  ["Sind die Passwoerter hier sauber gehasht?","Are the passwords properly hashed here?"],
  ["Kannst du die Dependencies updaten, ohne dass alles kaputtgeht?","Can you update the dependencies without breaking everything?"],
  ["Warum startet der Container nicht?","Why won't the container start?"],
  ["Bau einen Dark Mode Toggle in die Settings-Seite ein","Build a dark mode toggle into the settings page"],
  ["Das ist zu kompliziert, mach es einfacher","That's too complicated, make it simpler"],
  ["mach die Funktion pure, ohne Seiteneffekte","make the function pure, without side effects"],
  ["Gib mir einen Ueberblick ueber die Ordnerstruktur","Give me an overview of the folder structure"],
  ["Entferne den toten Code in utils.js","Remove the dead code in utils.js"],
  ["Der Fehler kommt nur in Safari","The error only occurs in Safari"],
  ["Das Memory Leak liegt vermutlich im Event Listener","The memory leak is probably in the event listener"],
  ["Mach Caching fuer die teuren Abfragen","Add caching for the expensive queries"],
  ["Vergleich die zwei Optionen kurz in einer Tabelle","Briefly compare the two options in a table"],
  ["Okay, dann machen wir es so","Okay, then let's do it that way"],
  ["Zeichne mir die Architektur als Mermaid Diagramm auf","Draw the architecture for me as a Mermaid diagram"],
  ["Mach einen Branch fuer das Feature und push ihn","Create a branch for the feature and push it"],
  ["Loes den Merge Konflikt in package.json","Resolve the merge conflict in package.json"],
  ["Schreib die Changelog fuer Version 2.3","Write the changelog for version 2.3"],
  ["Die Umlaute sind kaputt, vermutlich ein Encoding Problem","The umlauts are broken, probably an encoding problem"],
  ["Formatiere das Datum als TT.MM.JJJJ","Format the date as DD.MM.YYYY"],
  ["Der Button ist auf dem Handy abgeschnitten","The button is cut off on mobile"],
  ["wieso gibt die Funktion undefined zurueck?","why does the function return undefined?"],
  ["kannst du das nochmal probieren?","can you try that again?"],
  ["Lass die Finger von der Datei config.yml","Keep your hands off the file config.yml"],
  ["Richte eine GitHub Action ein, die bei jedem Push die Tests laufen laesst","Set up a GitHub Action that runs the tests on every push"],
  ["Zeig mir den Diff, bevor du was aenderst","Show me the diff before you change anything"],
  ["Schreib mir ein Angebot fuer ein Webprojekt, ca. 40 Stunden","Write me a quote for a web project, about 40 hours"],
  ["Mail noch nicht abschicken, ich will sie erst sehen","Don't send the email yet, I want to see it first"],
  ["Setz das Ticket PROJ-123 auf In Arbeit","Set ticket PROJ-123 to In Progress"],
  ["hm, warum?","hm, why?"],
  ["genau, das meinte ich","exactly, that's what I meant"],
  ["Kannst du die Funktion in eine Klasse umbauen?","Can you convert the function into a class?"],
  ["Die Session laeuft zu frueh ab, schau dir die Cookie-Einstellungen an","The session expires too early, look at the cookie settings"],
  ["Wo ist hier der Fehler? Ich sehe ihn nicht.","Where's the bug here? I can't see it."],
  ["Mock die Datenbank in den Tests","Mock the database in the tests"],
  ["schreib ein Skript fuer den Datenimport aus der CSV","write a script for the data import from the CSV"],
  ["ok super, und jetzt der naechste Schritt","ok great, and now the next step"],
  ["erklaer mir bitte wie dieses Projekt aufgebaut ist, ich bin neu im Team","please explain to me how this project is structured, I'm new to the team"],
  ["passt","works for me"],
  ["weiter","continue"],
  ["wie weit bist du?","how far along are you?"],
  ["kannst du mir erklaeren was dieser regex macht?","can you explain to me what this regex does?"],
  ["da ist ein Tippfehler im README, 'Instalation' statt 'Installation'","there's a typo in the README, 'Instalation' instead of 'Installation'"],
  ["Der Build auf CI schlaegt fehl, schau dir mal das Log an","The build on CI is failing, take a look at the log"],
  ["Fuege einen Index auf users.email hinzu","Add an index on users.email"],
  ["Gibt es hier eine SQL Injection Luecke?","Is there a SQL injection vulnerability here?"],
  ["Sollen wir hier Postgres oder MongoDB nehmen? Wir haben viele relationale Daten.","Should we use Postgres or MongoDB here? We have a lot of relational data."],
  ["stopp, nicht weitermachen","stop, don't continue"],
  ["Nein, noch nicht auf prod!","No, not to prod yet!"],
  ["Was ist der Unterschied zwischen useMemo und useCallback?","What's the difference between useMemo and useCallback?"],
  ["Extrahier die Validierung in eine eigene Funktion","Extract the validation into its own function"],
  ["Erstelle ein Jira Ticket fuer den Login-Bug mit Prioritaet hoch","Create a Jira ticket for the login bug with high priority"],
  ["Antworte auf die Mail von Herrn Huber, hoeflich aber bestimmt","Reply to Mr. Huber's email, polite but firm"],
  ["Pruef mal, ob in dem Vertrag eine Kuendigungsfrist steht","Check whether the contract states a notice period"],
  ["Die Rechnung braucht noch die UID-Nummer","The invoice still needs the VAT ID number"],
  ["ich glaub das ist ein race condition problem","I think this is a race condition problem"],
  ["Der Test ist flaky, mal gehts mal nicht","The test is flaky, sometimes it works and sometimes it doesn't"],
  ["Mach einen Rollback der letzten Migration","Roll back the last migration"],
  ["Wir brauchen Rate Limiting fuer den Login Endpoint","We need rate limiting for the login endpoint"],
  ["Pack den API Key in eine Umgebungsvariable, der steht im Code","Put the API key into an environment variable, it's in the code"],
  ["Dockerfile ist zu gross, mach ein multi-stage build","Dockerfile is too big, make a multi-stage build"],
  ["kannst du das Feature hinter einem Feature Flag verstecken?","can you hide the feature behind a feature flag?"],
  ["ja, aber nur fuer die Admin-Seite","yes, but only for the admin page"],
  ["Kannst du das kuerzer schreiben?","Can you write that more concisely?"],
  ["Was macht die Zeile 42 hier genau?","What exactly does line 42 do here?"],
  ["Suche alle TODOs im Code","Search for all TODOs in the code"],
  ["ich krieg einen CORS Fehler im Browser","I'm getting a CORS error in the browser"],
  ["Hier ist der Stacktrace, schau mal rein","Here's the stack trace, take a look"],
  ["Wie koennen wir die Ladezeit der Startseite halbieren?","How can we cut the load time of the homepage in half?"],
  ["Recherchier mal, welche Libraries fuer PDF-Erzeugung in Node taugen","Research which libraries are good for PDF generation in Node"],
  ["Ich waere fuer Option B, was meinst du?","I'd go for option B, what do you think?"],
  ["Brauchen wir hier wirklich Microservices? Wir sind nur zu dritt.","Do we really need microservices here? There are only three of us."],
  ["schreib eine commit message dafuer","write a commit message for that"],
  ["Moment, push noch nicht","Hold on, don't push yet"],
  ["Revert den letzten Commit, aber behalt die Aenderungen lokal","Revert the last commit, but keep the changes locally"],
  ["uebersetz die Fehlermeldungen ins Deutsche","translate the error messages into German"],
  ["Die Zeitzone stimmt nicht, wir speichern in UTC","The timezone is wrong, we store in UTC"],
  ["Fuege Pagination zur Liste hinzu, 20 Eintraege pro Seite","Add pagination to the list, 20 entries per page"],
  ["Mach das Layout responsive","Make the layout responsive"],
  ["Das war's, danke dir!","That's it, thank you!"],
  ["Nimm lieber axios statt fetch","Better use axios instead of fetch"],
  ["Was kostet uns das Hosting bei AWS ungefaehr pro Monat?","Roughly what does hosting on AWS cost us per month?"],
  ["Hast du das schon getestet?","Have you tested that already?"],
  ["Pruef die AGB auf DSGVO-Probleme","Check the terms and conditions for GDPR issues"],
  ["Schick dem Kunden eine Zahlungserinnerung fuer Rechnung 2024-017","Send the customer a payment reminder for invoice 2024-017"],
  ["Verschieb den Termin am Freitag auf 14 Uhr","Move Friday's appointment to 2 pm"],
  ["Schreib einen Kommentar ins Ticket, dass der Fix auf staging ist","Write a comment in the ticket saying the fix is on staging"],
  ["ne, so nicht","nope, not like that"],
  ["mach mal ein kleines Script, das alle alten Logs loescht","make a small script that deletes all old logs"],
  ["Wir nutzen jetzt Vite statt Webpack, passt die Config an","We use Vite instead of Webpack now, adjust the config"],
  ["Ist das thread-safe?","Is this thread-safe?"],
  ["Fuege Typen zu den Funktionsparametern hinzu","Add types to the function parameters"],
  ["Die Coverage ist nur bei 40 Prozent, was fehlt?","Coverage is only at 40 percent, what's missing?"],
  ["Kannst du eine kurze Antwort geben, ich bin gerade unterwegs?","Can you give a short answer, I'm on the go right now?"],
  ["Prueft der Code die Eingaben auf der Serverseite?","Does the code validate the inputs on the server side?"],
]
