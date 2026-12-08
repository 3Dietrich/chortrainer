/* ============================================================
   Chor-Trainer – Hauptlogik (trainer.js)
   ============================================================
   Enthält:
     1. Globale Variablen & Konstanten
     2. Settings-Persistenz (localStorage)
     3. AlphaTab API-Initialisierung
     4. Song-Laden & Voice-Splitting (MusicXML)
     5. UI-Steuerung (Buttons, Zoom, Text, Tempo …)
     6. Startup-Sequenz
   ============================================================ */


/* ====================
   1. GLOBALE VARIABLEN
   ==================== */

const el = document.getElementById('alphaTab');  // Notenbereich-Container

let activeTracks = new Set();   // Aktuell hervorgehobene Stimmen (Indizes)
let currentDb = -20;         // Hintergrund-Lautstärke in dB
const DB_STEP = 2;           // Schritt der Lautstärke "Andere Stimmen" in dB
const MIN_DB = -40;
const MAX_DB = 0;

let isLooping = false;  // Loop-Modus aktiv?
let metroProzent = 75;     // Lautstärke des Metronoms in % (50 – 100, 100 % = Mix-Faktor METRO_MAX)
let metronomLaut = 2.25;   // daraus der Mix-Faktor für alphaTab, wenn es an ist
let isCountIn = true;   // vor jedem Start einzählen? (Standard: an, 2 × ¼)
let countInArt = '2v';    // 'takt' = ein ganzer Takt, '2v' = zwei Viertel
let baseTempo = 110;    // Originaltempo aus dem Score
let aktuellesTempo = 110; // Notiertes Tempo an der Spielposition (Tempowechsel im Stück)
let tempoJeTakt = [];   // notiertes Tempo je Takt
let currentTempoFactor = 1.0;  // Tempo-Multiplikator (bis 24 BPM – 2.0)
let currentScale = 0.8;   // Noten-Zoom (0.4 – 2.5)
let currentTextSize = 16;    // Text-/Lyricsgröße in px
let taktOffset = 0;          // Taktnummer des ersten Takts minus 1 (aus der MusicXML)

let isSoloView = true;         // Nur gewählte Stimme zeigen (Standard an; ohne Auswahl alle)
let scrollNachRender = null;   // nach dem Laden eines Songs einmal dorthin scrollen (gemerkte Stelle, sonst oben)
let lastLoadedFile = null;     // zuletzt geladene MusicXML (gleicher Song = nur Klang gewechselt)
let pendingResume = null;      // {tick, play}: nach dem Neuladen hier weitermachen
let taktWahl = null;           // gewählter Takt (Tipp in die Noten, roter Rahmen), null = keiner
let strophe = 0;               // gewählte Strophe (0 = alle), siehe strophenErmitteln
let strophenBereiche = [];     // [{ start, ende }] in Ticks je Durchgang
// Kanon (siehe kanonErmitteln): hier oben, weil loopAnwenden und updateTrackVolumes sie früh lesen
let kanonInfo = null;          // { einsaetze: [{ index, ab }], ostinato: [index] } oder null
let kanonDrin = new Set();     // „Reinkommen“: Track-Indizes, die schon eingesetzt haben
let kanonUhr = null;           // geplanter genauer Einsatz (setTimeout)
let bereich = null;            // Abspielbereich { start, ende } in Ticks (dazu von, bis, vonAb, bisBis), null = keiner
let bereichVorschau = null;    // Bereich beim Ziehen, noch nicht gesetzt
const BEREICH_LOOP_START = true;   // neuer Bereich: Loop-Knopf neben Play zuerst an?
let bereichLoop = BEREICH_LOOP_START;
let trackMap = {              // Mapping der musikalischen Tracks
    soloToMaster: new Map(),
    masterToSolos: new Map(),
    isSoloTrack: new Set()
};


/* ==============================
   2. SETTINGS-PERSISTENZ
   ============================== */

const STORAGE_KEY = 'chorTrainerSettings';
const KLANG_GESANG_KEY = 'chorTrainerKlangGesang';  // Marke: einmalige Umstellung auf „Gesang" erledigt
let klangAufGesangUmgestellt = false;   // in dieser Sitzung von einer alten Wahl auf „Gesang" umgestellt

/** Alle aktuellen Toolbar-Einstellungen in localStorage speichern. */
function saveSettings() {
    const currentSong = document.getElementById('songSelect').value;

    // Bestehende Stimmen-Auswahl pro Song beibehalten
    const existingRaw = localStorage.getItem(STORAGE_KEY);
    let voices = {};
    if (existingRaw) {
        try {
            const existing = JSON.parse(existingRaw);
            voices = existing.voices || {};
        } catch (e) { }
    }
    voices[currentSong] = Array.from(activeTracks);

    const settings = {
        song: currentSong,
        sound: document.getElementById('soundSelect').value,
        volume: normalDb !== null ? normalDb : currentDb,   // Kanon: eigener Wert in KANON_STAND_KEY
        looping: isLooping,
        countIn: isCountIn,
        countInArt: countInArt,
        tempoFactor: currentTempoFactor,
        textSize: currentTextSize,
        zoomScale: currentScale,
        soloView: isSoloView,
        metronome: document.getElementById('metronomeBtn').classList.contains('active'),
        metroProzent: metroProzent,
        voices: voices
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

/** Gespeicherte Einstellungen laden und auf UI-Elemente anwenden. */
function loadSavedSettings() {
    const data = localStorage.getItem(STORAGE_KEY);

    if (!data) return;
    try {
        const s = JSON.parse(data);

        // Einmalige Umstellung auf „Gesang": Wer früher „Duu" oder einen anderen Klang
        // gewählt hatte, hört beim nächsten Öffnen „Gesang". Danach wird die eigene Wahl
        // wieder respektiert (Marke KLANG_GESANG_KEY gesetzt), damit man dauerhaft bei „Duu"
        // bleiben kann. Fängt zugleich alte, nicht mehr angebotene Klangnamen ab.
        if (!localStorage.getItem(KLANG_GESANG_KEY)) {
            if (s.sound && s.sound !== 'gesang') {
                s.sound = 'gesang';
                klangAufGesangUmgestellt = true;
                localStorage.setItem(STORAGE_KEY, JSON.stringify(s));   // gespeicherte Wahl dauerhaft überschreiben
            }
            localStorage.setItem(KLANG_GESANG_KEY, '1');
        }

        // Dropdowns wiederherstellen
        if (s.song) document.getElementById('songSelect').value = s.song;
        if (s.sound) document.getElementById('soundSelect').value = s.sound;
        // Klang aus der alten, längeren Liste → Standard "Gesang" (ohne Spuren klingt "Duu")
        if (!document.getElementById('soundSelect').value) document.getElementById('soundSelect').value = 'gesang';

        // Globale Variablen wiederherstellen
        if (s.volume !== undefined) currentDb = s.volume;
        if (s.looping !== undefined) isLooping = s.looping;
        if (s.countIn !== undefined) isCountIn = s.countIn;
        if (s.countInArt === 'takt' || s.countInArt === '2v') countInArt = s.countInArt;
        if (s.tempoFactor !== undefined) currentTempoFactor = s.tempoFactor;
        if (s.textSize !== undefined) currentTextSize = s.textSize;
        if (s.zoomScale !== undefined) currentScale = s.zoomScale;
        if (s.soloView !== undefined) isSoloView = s.soloView;

        // Button-Zustände visuell setzen
        const loopBtn = document.getElementById('loopBtn');
        if (loopBtn) loopBtn.classList.toggle('active', !!isLooping);

        const soloBtn = document.getElementById('soloBtn');
        if (soloBtn) soloBtn.classList.toggle('active', !!isSoloView);

        const metronomeBtn = document.getElementById('metronomeBtn');
        if (metronomeBtn) {
            metronomeBtn.classList.toggle('active', !!s.metronome);
        }
        // alter Mix-Faktor (metronomLaut) wird nicht übernommen: ohne metroProzent gilt 75 %
        if (s.metroProzent > 0) metroProzentSetzen(s.metroProzent, false);

    } catch (e) { console.error("Load settings failed", e); }
}

/** Kanon: früher war ① vorgewählt, dann klangen die anderen Einsätze nur im Hintergrund (-20 dB) und man
    hörte fast nur die erste Stimme. Diese alte Vorwahl einmal je Lied verwerfen (dann gilt „Alle“);
    was danach gewählt wird, bleibt wie bei jedem Lied gemerkt. Gibt die Stimmen oder null zurück. */
function kanonVorwahlPruefen(song, stimmen) {
    const opt = Array.from(document.getElementById('songSelect').options).find(o => o.value === song);
    if (!opt || opt.dataset.kanon === undefined) return stimmen;
    const merk = 'chorTrainerKanonAlle:' + song;
    if (localStorage.getItem(merk)) return stimmen;
    try { localStorage.setItem(merk, '1'); } catch (e) {}
    if (stimmen.length !== 1 || stimmen[0] !== 0) return stimmen;
    // auch aus dem Speicher nehmen, sonst holt der zweite Ladeweg sie zurück
    try {
        const s = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        if (s.voices) delete s.voices[song];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch (e) {}
    return null;
}

/** Song-spezifische Stimmenauswahl nach Score-Load wiederherstellen. */
function loadSavedSettingsForSong() {
    const data = localStorage.getItem(STORAGE_KEY);
    if (!data) return;
    try {
        const s = JSON.parse(data);
        const currentSong = document.getElementById('songSelect').value;
        const gemerkt = s.voices && s.voices[currentSong] && kanonVorwahlPruefen(currentSong, s.voices[currentSong]);
        if (gemerkt) {
            activeTracks = new Set(gemerkt);
        } else {
            activeTracks.clear();
        }
    } catch (e) { console.error("Load song settings failed", e); }
}

/* Stelle je Lied: Spielstelle (Tick), Scrollstelle, Bereich und dessen Loop. Übersteht
   Neuladen, Klangwechsel und das Beenden der App (Handy räumt sie im Hintergrund weg).
   Gemerkt wird unter dem Lied, das gerade zu sehen ist (lastLoadedFile), und erst,
   wenn es nach dem Laden wieder an seiner Stelle steht (stelleBereit). */
const STELLE_KEY = 'chorTrainerStelle';
let stelleBereit = false;

function stelleHolen(lied) {
    try { return JSON.parse(localStorage.getItem(STELLE_KEY) || '{}')[lied] || null; }
    catch (e) { return null; }
}

function stelleMerken() {
    if (!stelleBereit || !lastLoadedFile || !api.score) return;
    try {
        const alle = JSON.parse(localStorage.getItem(STELLE_KEY) || '{}');
        alle[lastLoadedFile] = {
            tick: api.tickPosition,
            scroll: Math.round(window.scrollY),
            bereich: bereich ? [bereich.start, bereich.ende] : null,
            loop: bereichLoop
        };
        localStorage.setItem(STELLE_KEY, JSON.stringify(alle));
    } catch (e) { }
}

// Beim Scrollen kurz warten, beim Spielen höchstens einmal je Sekunde (Ereignisse: Abschnitt 5)
let stelleZeit = null;
function stelleBald(ms) {
    if (stelleZeit) return;
    stelleZeit = setTimeout(() => { stelleZeit = null; stelleMerken(); }, ms);
}


/* ==============================
   3. ALPHATAB API
   ============================== */

/* Rand um die Noten: auf großen Bildschirmen alphaTabs Standard (35 px), auf
   Handys schmal, damit mehr Noten auf den Bildschirm passen.
   [links, oben, rechts, unten] in Bildschirmpixeln. */
function notenRand() {
    return innerWidth < 600 ? [10, 20, 10, 20] : [35, 35, 35, 35];
}

const api = new alphaTab.AlphaTabApi(el, {
    core: {
        // Rendern im Hauptthread: nur dort sieht alphaTab globalThis.tvTaktOffset
        useWorkers: false,
        // Alles sofort zeichnen: beim Nachladen blieben Teile nach Größenänderung leer,
        // bis man scrollte. Die Chorsätze sind klein genug.
        enableLazyLoading: false,
        // Notenköpfe einzeln treffbar: Tipp auf eine Note lässt sie erklingen
        includeNoteBounds: true
    },
    player: {
        enablePlayer: true,
        soundFont: "sonivox.sf2",
        metronomeChannel: 15,
        // Tipps in die Noten regelt der Trainer selbst (siehe „Tipps in die Noten“)
        enableUserInteraction: false
    },
    display: {
        layoutMode: 'page',
        scale: 0.8,
        padding: notenRand(),
        fontDirectory: 'font/',
        resources: {
            elementFonts: { effectLyrics: '18px Arial, sans-serif' }
        }
    }
});


/* ==============================
   4. SONG-LADEN & VOICE-SPLITTING
   ============================== */

/**
 * Notenbereich an die festen Leisten anpassen: oben die Kopfzeile, unten der
 * Spieler (nur auf dem Handy unten). Im Vollbild gelten die Werte aus style.css.
 * Der Scroll-Versatz sorgt dafür, dass alphaTab den aktuellen Takt beim
 * Mitscrollen nicht unter die Kopfzeile schiebt.
 */
/** Leiste einzeilig nur, wenn alles hineinpasst (ab 1400px, je nach Zahl der Stimmen). */
function leisteEinzeiligPruefen() {
    const leiste = document.getElementById('toolbar-root');
    document.body.classList.add('leiste-einzeilig');
    if (window.innerWidth < 1400 || leiste.scrollWidth > leiste.clientWidth + 1)
        document.body.classList.remove('leiste-einzeilig');
}

function adjustContentPadding() {
    if (document.body.classList.contains('vollbild')) {
        el.style.paddingTop = '';
        el.style.paddingBottom = '';
        document.getElementById('pageFoot').style.paddingBottom = '';
        api.settings.player.scrollOffsetY = -10;
        neuTakteMarkieren();   // Abstand oben geändert: „neu“ mitrücken
        return;
    }
    leisteEinzeiligPruefen();
    const headerHeight = document.getElementById('toolbar-root').offsetHeight;
    // Einstellungsfeld (breiter Bildschirm) hängt unter der Leiste, egal ob ein- oder zweizeilig
    document.documentElement.style.setProperty('--bar-h', headerHeight + 'px');
    const player = document.getElementById('player');
    const playerUnten = getComputedStyle(player).position === 'fixed';
    const hp = document.getElementById('hoerprobe');
    hp.style.top = (headerHeight + 8) + 'px';
    const hpHoehe = hp.hidden ? 0 : hp.offsetHeight + 6;
    el.style.paddingTop = (headerHeight + 8 + hpHoehe) + 'px';
    el.style.paddingBottom = '10px';
    document.getElementById('pageFoot').style.paddingBottom = ((playerUnten ? player.offsetHeight : 0) + 24) + 'px';
    // Knopf "Aufnahme anhören" mitrechnen, sonst rollt alphaTab den ersten Takt
    // so hoch, dass der Knopf unter der Kopfzeile verschwindet
    api.settings.player.scrollOffsetY = -(headerHeight + 10 + hpHoehe);
    neuTakteMarkieren();   // Abstand oben geändert: „neu“ mitrücken
}

/**
 * Gewählten Song laden, XML verarbeiten (Voice-Splitting),
 * und an AlphaTab übergeben.
 */
async function loadSelectedSong() {
    // Stelle des alten Lieds (bzw. vor dem Klangwechsel) sichern, bis zum Wiederherstellen ruhen
    stelleMerken();
    stelleBereit = false;
    // Bereich und Taktwahl gehören zum alten Lied
    anker = null;
    taktWahl = null;
    // Strophen gehören zum alten Lied: bis zur neuen Berechnung (midiLoaded) ganzes Lied
    strophe = 0;
    strophenBereiche = [];
    // Kanon-Stand gehört zum alten Lied (sonst dämpft er Spuren des neuen bis midiLoaded)
    kanonInfo = null;
    kanonNormalDb();
    clearTimeout(kanonUhr); kanonUhr = null;
    if (bereich) bereichAufheben();
    else api.playbackRange = null;
    // Eintrag "Chor-Login" in der Songauswahl: Auswahl zurücksetzen, zur Anmeldung
    const auswahl = document.getElementById('songSelect');
    // Kanon-Login mit Chor-Login: kein Umweg über kanon.php, die Kanons einfach zeigen und den ersten laden
    if (auswahl.value === KANON_LOGIN_WERT && hatZugang) {
        try { localStorage.setItem(KANON_KEY, '1'); } catch (e) {}
        kanonListeAnwenden();
        auswahl.value = KANON_OPTIONEN[0].value;
    }
    if (auswahl.value === LOGIN_WERT || auswahl.value === KANON_LOGIN_WERT) {
        const ziel = auswahl.value === LOGIN_WERT ? 'login.php' : 'kanon.php';
        if (lastLoadedFile) auswahl.value = lastLoadedFile;
        location.href = ziel;
        return;
    }
    // Chip "Gesang" zeigt, ob es für dieses Lied Gesang gibt (sonst klingt "Duu")
    buildSoundChips();

    // Gespeicherte Stimmen für diesen Song laden
    const data = localStorage.getItem(STORAGE_KEY);
    let savedVoices = null;
    if (data) {
        try {
            const s = JSON.parse(data);
            const currentSong = document.getElementById('songSelect').value;
            if (s.voices && s.voices[currentSong]) {
                savedVoices = kanonVorwahlPruefen(currentSong, s.voices[currentSong]);
            }
        } catch (e) { }
    }

    // State zurücksetzen
    if (savedVoices) {
        activeTracks = new Set(savedVoices);
    } else {
        activeTracks.clear();
    }
    trackMap = { soloToMaster: new Map(), masterToSolos: new Map(), isSoloTrack: new Set() };

    const file = document.getElementById('songSelect').value;
    const soundId = document.getElementById('soundSelect').value;
    saveSettings();

    // Läuft gerade die Wiedergabe, erst anhalten: Neuladen während des Abspielens
    // bringt die Audio-Ausgabe durcheinander. Beim Klangwechsel (gleicher Song)
    // geht es danach an derselben Stelle weiter.
    updateHoerprobe();
    const warAn = api.playerState === 1;
    if (warAn) api.pause();
    pendingResume = (file === lastLoadedFile && api.score)
        ? { tick: api.tickPosition, play: warAn }
        : null;
    lastLoadedFile = file;

    try {
        const response = await fetch(file);
        // Gesperrtes Lied ohne gültiges Cookie: zur Anmeldung
        if (response.status === 401) { location.href = 'login.php'; return; }
        const xmlText = await response.text();
        gesangPartitur = xmlText;
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(xmlText, "text/xml");

        // Taktnummern wie in MuseScore: alphaTab zählt immer ab 1, deshalb den
        // Versatz aus der Nummer des ersten Takts übernehmen (z.B. 4 bei weggelassenem
        // Vorspiel, 0 bei Auftakt). alphaTab_v1_8_1.js liest ihn aus globalThis.tvTaktOffset.
        const ersterTakt = parseInt(xmlDoc.querySelector('part > measure')?.getAttribute('number'), 10);
        taktOffset = Number.isNaN(ersterTakt) ? 0 : ersterTakt - 1;
        globalThis.tvTaktOffset = taktOffset;
        // Klangwechsel: die Noten bleiben, wo sie sind
        scrollNachRender = pendingResume ? null : (stelleHolen(file)?.scroll || 0);
        if (scrollNachRender) api.customScrollHandler = KEIN_ROLLEN;

        // Voice-Splitting: Jede Stimme/Staff-Kombination → eigener Track
        createSoloAudioTracks(xmlDoc, soundId);

        const blob = new Blob(
            [new XMLSerializer().serializeToString(xmlDoc)],
            { type: 'application/vnd.recordare.musicxml+xml' }
        );
        api.load(URL.createObjectURL(blob));

    } catch (e) {
        console.error("XML Processing failed, falling back to raw file", e);
        api.load(file);
    }
}

/**
 * Klammern (1.–2., 3. …) in alle Stimmen übernehmen. MuseScore schreibt <ending> nur in die
 * oberste Stimme; alphaTab setzt die Klammern eines Takts aber bei jeder Stimme neu und
 * übernimmt so die der letzten (keine). Ohne diese Kopie spielt der Trainer jede Klammer
 * bei jedem Durchgang, und der Gesang (gesang.py liest die oberste Stimme) läuft davon.
 */
function klammernAufAlleStimmen(xmlDoc) {
    const parts = Array.from(xmlDoc.querySelectorAll('part'));
    if (parts.length < 2) return;
    const vorlage = Array.from(parts[0].querySelectorAll(':scope > measure'));
    parts.slice(1).forEach(part => {
        const takte = Array.from(part.querySelectorAll(':scope > measure'));
        vorlage.forEach((m, i) => {
            const ziel = takte[i];
            if (!ziel) return;
            m.querySelectorAll(':scope > barline > ending').forEach(ending => {
                const ort = ending.parentNode.getAttribute('location') || 'right';
                let bl = Array.from(ziel.querySelectorAll(':scope > barline'))
                    .find(b => (b.getAttribute('location') || 'right') === ort);
                if (bl && bl.querySelector(':scope > ending')) return;
                if (!bl) {
                    bl = xmlDoc.createElement('barline');
                    bl.setAttribute('location', ort);
                    if (ort === 'left') ziel.insertBefore(bl, ziel.querySelector(':scope > note, :scope > direction, :scope > backup, :scope > forward'));
                    else ziel.appendChild(bl);
                }
                // MusicXML-Reihenfolge: bar-style … ending vor repeat
                bl.insertBefore(ending.cloneNode(true), bl.querySelector(':scope > repeat'));
            });
        });
    });
}

/**
 * MusicXML aufteilen: Mehrstimmige Parts → einzelne Solo-Parts.
 * Sortiert nach SATB, weist jedem Part einen eigenen MIDI-Kanal zu.
 *
 * @param {Document} xmlDoc  – Das geparste MusicXML-Dokument
 * @param {string}   soundId – MIDI-Programm-Nummer für das Instrument
 */
function createSoloAudioTracks(xmlDoc, soundId) {
    klammernAufAlleStimmen(xmlDoc);
    const parts = Array.from(xmlDoc.querySelectorAll('part'));
    const partList = xmlDoc.querySelector('part-list');
    const scoreRoot = xmlDoc.documentElement;

    // Sortier-Priorität: Sopran → Alt → Tenor → Bass → Rest
    const getRank = (name) => {
        const n = name.toLowerCase();
        if (n.includes('sopran')) return 1;
        if (n.includes('alt')) return 2;
        if (n.includes('tenor')) return 3;
        if (n.includes('bass')) return 4;
        return 99;
    };

    const processedParts = [];

    parts.forEach((part, pIdx) => {
        const partId = part.getAttribute('id');
        const scorePart = xmlDoc.querySelector(`score-part[id="${partId}"]`);
        if (!scorePart) return;

        const partName = scorePart.querySelector('part-name').textContent;

        // Alle Stimme/Staff-Kombinationen ermitteln
        const voiceKeys = new Set();
        part.querySelectorAll('note').forEach(n => {
            const v = n.querySelector('voice')?.textContent || "1";
            const s = n.querySelector('staff')?.textContent || "1";
            voiceKeys.add(`${s}-${v}`);
        });

        if (voiceKeys.size > 1) {
            // Mehrstimmig → in einzelne Parts aufteilen
            const sortedKeys = Array.from(voiceKeys).sort();
            sortedKeys.forEach((key, kIdx) => {
                const [staffId, voiceId] = key.split('-');
                const soloId = `${partId}_s${staffId}_v${voiceId}`;
                const soloName = `${partName} ${kIdx + 1}`;

                // Score-Part klonen & umbenennen
                const soloScorePart = scorePart.cloneNode(true);
                soloScorePart.setAttribute('id', soloId);
                soloScorePart.querySelector('part-name').textContent = soloName;
                if (soloScorePart.querySelector('part-abbreviation'))
                    soloScorePart.querySelector('part-abbreviation').textContent = soloName.charAt(0);

                const instrument = soloScorePart.querySelector('score-instrument');
                if (instrument) instrument.setAttribute('id', soloId + "-I1");

                // Part-Daten klonen & fremde Noten entfernen
                const soloPart = part.cloneNode(true);
                soloPart.setAttribute('id', soloId);
                soloPart.querySelectorAll('measure').forEach(m => {
                    m.querySelectorAll('note').forEach(n => {
                        const v = n.querySelector('voice')?.textContent || "1";
                        const s = n.querySelector('staff')?.textContent || "1";
                        if (v !== voiceId || s !== staffId) n.remove();
                    });
                });

                processedParts.push({
                    scorePart: soloScorePart, part: soloPart,
                    rank: getRank(soloName), name: soloName,
                    originalIdx: pIdx * 100 + kIdx
                });
            });
            // Original-Part entfernen
            scorePart.remove();
            part.remove();
        } else {
            // Einstimmig → direkt übernehmen
            processedParts.push({
                scorePart, part,
                rank: getRank(partName), name: partName,
                originalIdx: pIdx * 100
            });
        }
    });

    // Nach SATB sortieren
    processedParts.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        return a.originalIdx - b.originalIdx;
    });

    // Part-Liste neu aufbauen & MIDI-Instrument setzen
    partList.innerHTML = '';
    processedParts.forEach(p => {
        const sp = p.scorePart;
        const pt = p.part;

        // Alte MIDI-Tags entfernen
        sp.querySelectorAll('midi-instrument, midi-device').forEach(el => el.remove());

        const instrId = (sp.querySelector('score-instrument')?.getAttribute('id')) || (sp.getAttribute('id') + "-I1");
        const midiInstr = xmlDoc.createElement('midi-instrument');
        midiInstr.setAttribute('id', instrId);
        const midiChan = xmlDoc.createElement('midi-channel');
        midiInstr.appendChild(midiChan);
        const midiProg = xmlDoc.createElement('midi-program');
        // Gesang: die Synth-Spur bleibt stumm, für angetippte Noten klingt "Duu"
        midiProg.textContent = soundId === 'gesang' ? '54' : soundId;
        midiInstr.appendChild(midiProg);
        sp.appendChild(midiInstr);

        partList.appendChild(sp);
        scoreRoot.appendChild(pt);
    });

    // Eindeutige MIDI-Kanäle vergeben (Kanal 10 = Drums überspringen)
    let nextCh = 1;
    xmlDoc.querySelectorAll('score-part').forEach(sp => {
        if (nextCh === 10) nextCh++;
        if (nextCh === 16) nextCh++;
        const mc = sp.querySelector('midi-channel');
        if (mc) mc.textContent = nextCh++;
    });
}


/* ==============================
   5. UI-STEUERUNG
   ============================== */

/**
 * Kopfzeile unter dem Titel: „Text: …“ links, „Musik: …“ rechts, in einer Zeile.
 * alphaTab legt den Komponisten aus MusicXML unter „artist“ ab (zentriert) und
 * beschriftet Text/Musik englisch. Die Vorsätze aus den MuseScore-Credits
 * („Text:“, „Musik:“) fallen weg, die Vorlage setzt sie wieder.
 */
function kopfzeileSetzen(score) {
    const ohneVorsatz = (s, v) => (s || '').replace(new RegExp('^\\s*' + v + '\\s*:\\s*', 'i'), '');
    score.words = ohneVorsatz(score.words, 'Text');
    if (score.artist && !score.music) {
        score.music = ohneVorsatz(score.artist, 'Musik');
        score.artist = '';
    }
    const M = alphaTab.model;
    if (!score.style) score.style = new M.ScoreStyle();
    // ScoreSubElement: Words 4, Music 5, WordsAndMusic 6 · TextAlign: Left 0, Right 2
    score.style.headerAndFooter.set(4, new M.HeaderFooterStyle('Text: %WORDS%', undefined, 0));
    score.style.headerAndFooter.set(5, new M.HeaderFooterStyle('Musik: %MUSIC%', undefined, 2));
    score.style.headerAndFooter.set(6, new M.HeaderFooterStyle('Text und Musik: %MUSIC%', undefined, 2));
}

/* --- Score geladen: Buttons erzeugen, Tracks konfigurieren --- */
api.scoreLoaded.on(score => {
    kopfzeileSetzen(score);
    tonAufScore(score);   // Transposition vor Midi und Zeichnen (alphaTab baut beides gleich danach)
    tonAnzeigen();
    baseTempo = score.tempo || 120;
    // Tempowechsel: der %-Regler wirkt als Faktor auf jedes notierte Tempo, die
    // BPM-Anzeige zeigt das Tempo des Takts, in dem die Wiedergabe gerade steht
    let t = baseTempo;
    tempoJeTakt = score.masterBars.map(m => (t = m.tempoAutomations.length ? m.tempoAutomations[m.tempoAutomations.length - 1].value : t));
    aktuellesTempo = baseTempo;
    updateBpmDisplay();

    // Musikalische Tracks filtern (Ghost-Track "Conductor" bei Index 0 ignorieren)
    const musicalTracks = score.tracks.filter(t => t.name && t.staves.length > 0);
    trackMap = {
        allMusicalTracks: musicalTracks,
        trackToIndex: new Map(musicalTracks.map(t => [t, score.tracks.indexOf(t)]))
    };
    console.log("Musical Tracks found:", musicalTracks.map(t => t.name));

    systemTexteSammeln(musicalTracks);
    loadSavedSettingsForSong();
    generateVoiceButtons(score);
    varianteLaden(score);
    updateTrackButtons();
    gesangLaden();
    gesangHinweisZeigen();
    updateTrackVolumes();
    pegelGeladen.then(updateTrackVolumes);
    pegelAdminZeilen();
    updateView();

    setTimeout(adjustContentPadding, 100);
    const lied = lastLoadedFile;
    setTimeout(() => resumeWhenReady(lied), 400);
});

/** Nach dem Laden die gemerkte Stelle wiederherstellen (Bereich, Loop, Spielstelle), beim
    Klangwechsel die Spielstelle von eben und ggf. weiterspielen. */
function resumeWhenReady(lied, versuch = 0) {
    if (lied !== lastLoadedFile) return;   // inzwischen anderes Lied
    if (!api.isReadyForPlayback || !api.tickCache) {
        if (versuch < 50) setTimeout(() => resumeWhenReady(lied, versuch + 1), 100);
        else { pendingResume = null; stelleBereit = true; }
        return;
    }
    const r = pendingResume;
    pendingResume = null;
    const s = stelleHolen(lied);
    const takte = api.tickCache.masterBars;
    const liedEnde = takte.length ? takte[takte.length - 1].end : 0;
    const b = s && s.bereich;
    if (b && b[0] >= 0 && b[1] <= liedEnde && b[1] - b[0] >= BEREICH_SCHRITT) {
        bereich = { start: b[0], ende: b[1] };
        bereichLoop = s.loop !== false;
        bereichAnwenden();
        loopAnwenden();
    }
    const tick = r ? r.tick : s && s.tick;
    if (tick > 0 && tick < liedEnde) api.tickPosition = tick;
    stelleBereit = true;
    if (r && r.play) api.play();
}

/** Stimmen-Buttons (Alle, Sopran, Alt, Tenor, Bass …) dynamisch erzeugen. */
function generateVoiceButtons(score) {
    const container = document.getElementById('voiceControls');
    container.innerHTML = '';

    // "Alle"-Button
    const allBtn = document.createElement('button');
    allBtn.className = 'v-btn all';
    allBtn.id = 'voice-btn-all';
    // Kanon (@dd 20261208): links der Schalter „Kanon“ statt „Alle“ (kanonSchalter)
    const kanonLied = kanonAngabe() > 0 && trackMap.allMusicalTracks.filter(t => /^Einsatz \d$/.test(spurName(t))).length > 1;
    container.classList.toggle('kanon-leiste', kanonLied);
    allBtn.innerText = kanonLied ? 'Kanon' : 'Alle';
    allBtn.title = kanonLied ? 'Stimmen nacheinander einsetzen lassen' : '';
    allBtn.onclick = () => kanonLied ? kanonSchalter() : resetVoices();
    container.appendChild(allBtn);

    // Stimmname normalisieren (z.B. "Sopran 1" → "Sopran")
    const normalize = (name) => {
        const low = name.toLowerCase();
        if (low.includes('sopran')) return 'Sopran';
        if (low.includes('alt')) return 'Alt';
        if (low.includes('tenor')) return 'Tenor';
        if (low.includes('bass')) return 'Bass';
        return name;
    };

    // Button-Daten zusammenstellen
    let items = [];
    trackMap.allMusicalTracks.forEach(t => {
        const originalIndex = trackMap.trackToIndex.get(t);
        items.push({ index: originalIndex, name: t.name, normName: normalize(t.name) });
    });

    // SATB-Sortierung
    const voiceRank = { 'Sopran': 1, 'Alt': 2, 'Tenor': 3, 'Bass': 4 };
    items.sort((a, b) => {
        const rankA = voiceRank[a.normName] || 99;
        const rankB = voiceRank[b.normName] || 99;
        if (rankA !== rankB) return rankA - rankB;
        return a.index - b.index;
    });

    // Buttons erzeugen
    items.forEach(item => {
        const btn = document.createElement('button');
        btn.className = 'v-btn toggle-voice-btn';
        btn.id = 'voice-btn-' + item.index;

        // Kurzlabel: S1, A, T2 … (Ziffer eigenes Element, damit sie in der engen Leiste kleiner werden kann)
        const spanShort = document.createElement('span');
        spanShort.className = 'btn-short-text';
        spanShort.innerText = item.normName.charAt(0).toUpperCase();
        // Kanon (@dd 20261208): „Einsatz 2“ heißt im Knopf ② wie im Notenblatt
        const einsatz = kanonAngabe() ? item.name.replace(/\u00a0/g, ' ').match(/^Einsatz (\d)$/) : null;
        const numMatch = einsatz ? null : item.name.match(/\d+/);
        if (einsatz) {
            spanShort.innerText = '①②③④⑤⑥⑦⑧⑨'[+einsatz[1] - 1];
            btn.style.setProperty('--farbe', KANON_FARBEN[(+einsatz[1] - 1) % KANON_FARBEN.length]);
        } else if (kanonAngabe() && /^Ostinato/i.test(item.name)) btn.style.setProperty('--farbe', OSTINATO_FARBE);
        if (numMatch) {
            const nr = document.createElement('small');
            nr.className = 'v-nr';
            nr.innerText = numMatch[0];
            spanShort.appendChild(nr);
        }

        const spanLong = document.createElement('span');
        spanLong.className = 'btn-long-text';
        spanLong.innerText = item.name;

        btn.appendChild(spanShort);
        btn.appendChild(spanLong);
        btn.onclick = () => toggleTrack(item.index);
        container.appendChild(btn);
    });
    stimmenLeisteEinpassen();
}

/**
 * Stimmenleiste auf schmalen Handys einpassen: Bei vielen Stimmen (z.B. S S2 A A2 T B
 * auf 320 px oder quer neben der Bedienung) rutschten die letzten Knöpfe unter den
 * Nachbarknopf und waren nicht erreichbar. Stufe „eng“: weniger Innenabstand, kleinere
 * Schrift, Ziffer klein. Stufe „enger“: noch kleiner, Nachbarknöpfe schmaler.
 * Läuft nach dem Erzeugen und bei jeder Größenänderung der Leiste.
 */
function stimmenLeisteEinpassen() {
    const seg = document.getElementById('voiceControls');
    if (!seg || !seg.clientWidth) return;   // verborgen (Vollbild): nichts messen
    const zuBreit = () => seg.scrollWidth > seg.clientWidth + 1;
    seg.classList.remove('eng', 'enger');
    if (!zuBreit()) return;
    seg.classList.add('eng');
    if (!zuBreit()) return;
    seg.classList.add('enger');
}
// trainer.js steht am Ende von <body>: die Leiste gibt es schon (Drehen, Vollbild zurück, Fenstergröße)
if (window.ResizeObserver && document.getElementById('voiceControls'))
    new ResizeObserver(() => stimmenLeisteEinpassen()).observe(document.getElementById('voiceControls'));

/** Einzelne Stimme an-/abwählen. */
function toggleTrack(index) {
    // Kanon: ① bleibt immer an (die eine sichtbare Stimme)
    if (kanonInfo && index === kanonInfo.einsaetze[0].index) return;
    if (activeTracks.has(index)) {
        activeTracks.delete(index);
    } else {
        activeTracks.add(index);
    }
    updateTrackButtons();
    updateTrackVolumes();
    if (kanonInfo) kanonMarken();
    else if (isSoloView) updateView();
    saveSettings();
}

/** Alle Stimmen zurücksetzen (keine hervorgehoben). */
function resetVoices() {
    activeTracks.clear();
    updateTrackButtons();
    updateTrackVolumes();
    if (isSoloView) updateView();
    saveSettings();
}

/** Button-Styling an activeTracks anpassen, Beschriftung von "Nur …" mitführen. */
function updateTrackButtons() {
    const names = [];
    document.querySelectorAll('.toggle-voice-btn').forEach(btn => {
        const idx = parseInt(btn.id.replace('voice-btn-', ''));
        const on = activeTracks.has(idx);
        btn.classList.toggle('active', on);
        if (on) names.push(btn.querySelector('.btn-long-text').innerText);
    });
    const allBtn = document.getElementById('voice-btn-all');
    if (allBtn) allBtn.classList.toggle('active', kanonInfo ? kanonAn : activeTracks.size === 0);

    const label = document.getElementById('soloLabel');
    // „ zeigen“ steht daneben (index.html) und fällt auf schmalen Bildschirmen weg
    if (label) label.innerText = names.length === 1 ? 'Nur ' + names[0] : 'Nur gewählte';
    nurKnopfZeigen();
}

/** Knopf „nur gewählte zeigen“ in der Stimmenleiste: bei „Alle“ ausgegraut. */
function nurKnopfZeigen() {
    const nur = document.getElementById('nurBtn');
    if (!nur) return;
    nur.disabled = activeTracks.size === 0;
    // Kanon (@dd 20261208): zu sehen ist ohnehin nur ①, „nur gewählte zeigen“ entfällt dort
    nur.hidden = !!kanonInfo;
    const zeile = document.getElementById('soloZeile');
    if (zeile) zeile.hidden = !!kanonInfo;
    // „Andere Stimmen“ wirkt nur, wenn eine Stimme gewählt ist: sonst blass (Kanon: ① ist die eigene)
    const chor = document.getElementById('chorRegler');
    if (chor) chor.classList.toggle('blass', !kanonInfo && activeTracks.size === 0);
    nur.classList.toggle('active', isSoloView);
    nur.setAttribute('aria-pressed', isSoloView);
}

/** Lautstärke pro Track setzen: Vordergrund = 100%, Hintergrund = currentDb. */
function updateTrackVolumes() {
    const bgAmp = bgAmplitude();
    const allActive = (activeTracks.size === 0);

    api.score.tracks.forEach((t, i) => {
        // Ghost-Track stumm schalten
        if (!t.name || t.staves.length === 0) {
            api.changeTrackVolume([t], 0);
            return;
        }
        // Vordergrund 100 %, Hintergrund bgAmp
        // Kanon: Einsätze und Ostinato nur nach der Kanon-Wahl, die Stimmenknöpfe wählen dort die Markierungen
        const kf = kanonFaktor(i);
        const laut = kf !== null ? kf : ((allActive || activeTracks.has(i)) ? 1.0 : bgAmp);
        const stimme = gesang[spurName(t)];
        if (stimme) {
            stimme.gain.gain.setTargetAtTime(laut * stimmPegel(t), gesangKontext().currentTime, 0.02);
            api.changeTrackVolume([t], 0);   // gesungen wird aus der Aufnahme
        } else {
            api.changeTrackVolume([t], laut);
        }
    });
}

/* --- Gesang: vorab gerenderte Stimmen (data-gesang am Lied, Ordner von werkzeug/gesang.py) ---
   alphaTab bleibt der Taktgeber: Strich, Einzählen, Metronom, Bereich, Sprünge und Tempo
   laufen wie beim Synth, dessen Spur der Stimme ist dann stumm. Die Aufnahmen laufen über
   Web Audio: einmal zur Player-Position eingeplant, danach nur bei echter Abweichung neu
   angesetzt (kein laufendes Nachregeln, das knackt). Langsamere Tempo-Stufen liegen
   vorgerendert auf dem Server (stimmen.json "tempi"); vom nächstliegenden Stand wird nur
   der Rest tonhöhenecht gedehnt (WSOLA im Worker), so rechnet das Handy wenig. */
const GESANG_SR = 22050;
const GESANG_PEGEL = 1.6;   // Gesamtlautstärke Gesang (Spuren liegen bei -24 dBFS je Stimme)
let gesang = {};          // Trackname -> { roh: Float32Array der Stufe, gain: GainNode }
/** Name einer Spur wie in stimmen.json und den Dateinamen: MuseScore schreibt in Namen wie
    „Sopran 2“ ein geschütztes Leerzeichen, gesang.py ein normales. */
const spurName = t => t.name.replace(/\u00a0/g, ' ');
/* --- Pegel je Stimme (Admin) ---
   pegel.json liegt beim Motor: { "<Lieddatei>": { "<Stimme>": dB } }. Der Trainer liest sie überall
   und gleicht damit den Gesang ab (hohe Stimmen klingen verhauchter und wirken leiser). Setzen kann
   man die Werte nur mit ?admin auf einer Seite, deren Server POST /__pegel kennt (Hörseite am Mac);
   ausliefern.py nimmt die Datei mit. */
let pegelAlle = {};
const pegelGeladen = fetch('pegel.json', { cache: 'no-cache' })
    .then(r => r.ok ? r.json() : {}).catch(() => ({}))
    .then(p => { pegelAlle = (p && typeof p === 'object') ? p : {}; });
const pegelLied = () => document.getElementById('songSelect').value;
function stimmPegel(t) {
    const db = (pegelAlle[pegelLied()] || {})[spurName(t)] || 0;
    return Math.pow(10, db / 20);
}
let gesangInfo = null;    // stimmen.json des Lieds
let gesangStufe = null;   // geladene Tempo-Stufe in %
let gesangCtx = null;
let gesangLauf = null;    // { quellen, ctxStart, pos, tempo, abw } während des Abspielens
let gesangTempo = null;   // Tempo der Puffer in gesangPuffer
let gesangTon = 0;        // Transposition der Puffer in gesangPuffer (Halbtöne)
let gesangPuffer = {};    // Trackname -> AudioBuffer (passend zu gesangTempo)
let gesangRechnet = false;
let gesangPartitur = '';  // MusicXML-Text des geladenen Lieds (Abgleich mit stand.txt)

/** Passen die Spuren noch zur Partitur? stand.txt = SHA-256 der MusicXML beim Rendern. */
async function gesangPasst(ordner) {
    try {
        const r = await fetch(ordner + '/stand.txt', { cache: 'no-cache' });
        if (!r.ok) return false;
        const soll = (await r.text()).trim();
        if (!crypto.subtle) return true;   // ohne https kein Abgleich möglich
        const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(gesangPartitur));
        return soll === Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return false; }
}

function gesangOrdner(opt = document.getElementById('songSelect').selectedOptions[0]) {
    return opt ? opt.dataset.gesang : undefined;
}

async function gesangInfoHolen(ordner) {
    try {
        const r = await fetch(ordner + '/stimmen.json', { cache: 'no-cache' });
        return r.ok ? await r.json() : null;
    } catch (e) { return null; }
}

/** Dateiname einer Spur in einer Tempo-Stufe (100 = ohne Zusatz). */
function gesangDatei(ordner, name, stufe) {
    return ordner + '/' + encodeURIComponent(name) + (stufe === 100 ? '' : '_' + stufe) + '.mp3';
}

let gesangSumme = null;   // alle Stimmen -> Begrenzer -> Ausgang
function gesangKontext() {
    if (!gesangCtx) {
        try { gesangCtx = new AudioContext({ sampleRate: GESANG_SR }); }
        catch (e) { gesangCtx = new AudioContext(); }
        // Begrenzer: mehrere Stimmen zusammen dürfen nie übersteuern (das knackt)
        const grenze = gesangCtx.createDynamicsCompressor();
        grenze.threshold.value = -6;
        grenze.knee.value = 6;
        grenze.ratio.value = 12;
        grenze.attack.value = 0.003;
        grenze.release.value = 0.15;
        grenze.connect(gesangCtx.destination);
        gesangSumme = gesangCtx.createGain();
        gesangSumme.gain.value = GESANG_PEGEL;
        gesangSumme.connect(grenze);
    }
    return gesangCtx;
}

async function gesangLaden() {
    gesangStopp();
    gesang = {};
    gesangInfo = null;
    gesangStufe = null;
    gesangPuffer = {};
    gesangTempo = null;
    gesangRechnet = false;
    gesangAuftrag++;
    const ordner = gesangOrdner();
    if (!ordner || document.getElementById('soundSelect').value !== 'gesang') return;
    const score = api.score;
    const [info, passt] = await Promise.all([gesangInfoHolen(ordner), gesangPasst(ordner)]);
    if (api.score !== score) return;   // inzwischen anderes Lied
    if (!info || !passt) {
        // Noten geändert, Spuren veraltet: lieber Synth als falscher Gesang
        if (!passt) console.warn('Gesang passt nicht mehr zur Partitur:', ordner);
        return;
    }
    gesangInfo = info;
    const ctx = gesangKontext();
    score.tracks.forEach(t => {
        if (!t.name || t.staves.length === 0 || !info.stimmen[spurName(t)]) return;
        const g = { roh: null, gain: ctx.createGain() };
        g.gain.connect(gesangSumme);
        gesang[spurName(t)] = g;
    });
    // Mehr Stimmen, mehr Summe: ab der fünften Stimme den Gesamtpegel im Verhältnis senken
    // (4 Stimmen = GESANG_PEGEL wie bisher, 6 Stimmen = zwei Drittel)
    gesangSumme.gain.value = GESANG_PEGEL * Math.min(1, 4 / Math.max(1, Object.keys(gesang).length));
    updateTrackVolumes();
    gesangVorbereiten(api.playbackSpeed || 1);
}

/** Hinweis unter der Klangwahl: Gesang fehlt, ist veraltet oder nur teilweise da. */
async function gesangHinweisZeigen() {
    const el = document.getElementById('gesangHinweis');
    if (!el || !api.score) return;
    const score = api.score;
    const ordner = gesangOrdner();
    const namen = score.tracks.filter(t => t.name && t.staves.length > 0).map(spurName);
    const liste = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' und ' + l[l.length - 1] : l[0];
    let text = '';
    if (!ordner) {
        text = 'Gesang: für dieses Lied noch nicht da, es klingt „Duu“.';
    } else {
        const info = (await gesangInfoHolen(ordner)) || { stimmen: {} };
        if (!(await gesangPasst(ordner))) {
            text = 'Gesang: Die Noten wurden geändert, der Gesang wird noch angepasst. Bis dahin klingt „Duu“.';
        } else {
            const fehlt = namen.filter(n => !info.stimmen[n]);
            const du = namen.filter(n => info.stimmen[n] === 'vokalise');
            const teile = [];
            if (fehlt.length === namen.length) teile.push('für dieses Lied noch nicht da, es klingt „Duu“');
            else if (fehlt.length) teile.push(liste(fehlt) + ' noch ohne Gesang (klingt „Duu“)');
            if (du.length) teile.push(liste(du) + ' ohne Text, singt auf „du“');
            if (teile.length) text = 'Gesang: ' + teile.join('; ') + '.';
        }
    }
    if (api.score !== score) return;   // inzwischen anderes Lied
    el.textContent = text;
    el.hidden = !text;
}

/** Tonhöhenecht dehnen (WSOLA): tempo > 1 = schneller. */
function gesangDehnen(x, tempo) {
    if (tempo === 1) return x;
    const N = 1024, H = 512, TOL = 256;
    const n = Math.floor(x.length / tempo);
    const y = new Float32Array(n + N);
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    let vorher = 0;
    for (let o = 0; o < n; o += H) {
        let p = Math.round(o * tempo);
        if (o > 0) {
            // Stelle suchen, die am besten an das vorige Stück anschließt
            const nat = vorher + H, ideal = p;
            let best = -Infinity;
            for (let d = -TOL; d <= TOL; d += 4) {
                const q = ideal + d;
                if (q < 0 || q + N > x.length || nat + N > x.length) continue;
                let c = 0;
                for (let i = 0; i < N; i += 8) c += x[q + i] * x[nat + i];
                if (c > best) { best = c; p = q; }
            }
        }
        if (p + N > x.length) break;
        for (let i = 0; i < N; i++) y[o + i] += x[p + i] * w[i];
        vorher = p;
    }
    return y.subarray(0, n);
}

/** Puffer für das Tempo vorbereiten: nächstliegende Stufe laden (falls nicht schon da),
    den Rest im Worker dehnen. Ein neuerer Auftrag (Tempo weitergeschoben) verwirft ältere. */
let gesangWorker = null, gesangAuftrag = 0;
async function gesangVorbereiten(tempo) {
    if (!gesangInfo) return;
    const ctx = gesangKontext(), nr = ++gesangAuftrag;
    const ordner = gesangOrdner();
    const stufen = gesangInfo.tempi || [100];
    const stufe = stufen.reduce((a, b) => Math.abs(Math.log(tempo * 100 / b)) < Math.abs(Math.log(tempo * 100 / a)) ? b : a);
    gesangRechnet = true;
    if (gesangStufe !== stufe) {
        const namen = Object.keys(gesang);
        const daten = await Promise.all(namen.map(n => fetch(gesangDatei(ordner, n, stufe))
            .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
            .then(d => ctx.decodeAudioData(d))
            .then(b => b.getChannelData(0))
            .catch(() => null)));
        if (nr !== gesangAuftrag) return;
        namen.forEach((n, i) => {
            if (daten[i]) gesang[n].roh = daten[i];
            else { delete gesang[n]; }   // Spur fehlt: diese Stimme spielt der Synth
        });
        gesangStufe = stufe;
        updateTrackVolumes();
    }
    // Transposition: Puffer um r länger dehnen und mit r schneller abspielen (playbackRate),
    // so stimmt die Dauer wieder und die Tonhöhe liegt um ton Halbtöne verschoben
    const tonJetzt = ton, r = Math.pow(2, tonJetzt / 12);
    const rest = tempo * 100 / stufe / r;
    const namen = Object.keys(gesang).filter(n => gesang[n].roh);
    let puffer = {};
    if (Math.abs(rest - 1) < 0.005) {
        // Genau eine Stufe: nichts zu rechnen
        namen.forEach(n => {
            const b = ctx.createBuffer(1, gesang[n].roh.length, ctx.sampleRate);
            b.copyToChannel(gesang[n].roh, 0);
            puffer[n] = b;
        });
    } else {
        if (!gesangWorker) {
            const code = gesangDehnen.toString() + '\nonmessage = e => { const y = gesangDehnen(e.data.x, e.data.tempo); postMessage({ nr: e.data.nr, name: e.data.name, y }, [y.buffer]); };';
            gesangWorker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        }
        puffer = await new Promise(fertig => {
            const p = {};
            let offen = namen.length;
            if (!offen) fertig(p);
            gesangWorker.onmessage = e => {
                if (e.data.nr !== gesangAuftrag) return;
                const b = ctx.createBuffer(1, e.data.y.length, ctx.sampleRate);
                b.copyToChannel(e.data.y, 0);
                p[e.data.name] = b;
                if (--offen === 0) fertig(p);
            };
            // Kopie schicken, das Original bleibt für das nächste Tempo
            namen.forEach(n => gesangWorker.postMessage({ nr, name: n, tempo: rest, x: gesang[n].roh.slice() }));
        });
    }
    if (nr !== gesangAuftrag) return;
    gesangPuffer = puffer;
    gesangTempo = tempo;
    gesangTon = tonJetzt;
    gesangRechnet = false;
}

/** Nach Tempo-Änderung: kurz abwarten (Regler wird noch geschoben), dann vorbereiten. */
let gesangTempoZeit = null;
function gesangTempoGeaendert() {
    if (!Object.keys(gesang).length) return;
    clearTimeout(gesangTempoZeit);
    gesangTempoZeit = setTimeout(() => {
        if (gesangTempo !== (api.playbackSpeed || 1)) gesangVorbereiten(api.playbackSpeed || 1);
    }, 400);
}

function gesangStopp() {
    if (!gesangLauf) return;
    gesangLauf.quellen.forEach(q => { try { q.stop(); } catch (e) { } });
    gesangLauf = null;
}

/** Aufnahmen an die Player-Position (ms Wiedergabezeit) anlegen. */
function gesangFolgen(zeitMs) {
    const namen = Object.keys(gesang);
    if (!namen.length) return;
    const laeuft = api.playerState === 1 && !einzaehlPhase;
    if (!laeuft) { gesangStopp(); return; }
    const tempo = api.playbackSpeed || 1;
    if (gesangTempo !== tempo || gesangTon !== ton) {
        // Puffer passen (noch) nicht zu Tempo oder Ton: still, bis sie fertig sind
        gesangStopp();
        if (!gesangRechnet) gesangVorbereiten(tempo);
        return;
    }
    const ctx = gesangKontext();
    if (ctx.state === 'suspended') ctx.resume();
    // alphaTab meldet die Zeit beim eingestellten Tempo; Liedzeit = Originaltempo
    const ziel = (zeitMs ?? api.timePosition) * tempo / 1000;
    if (gesangLauf) {
        const l = gesangLauf;
        const jetzt = l.pos + (ctx.currentTime - l.ctxStart) * tempo;
        // Die Player-Position kommt in Puffer-Schritten: Abweichung glätten,
        // neu ansetzen nur bei echtem Versatz (Sprung, Bereich, Hänger)
        l.abw = 0.8 * l.abw + 0.2 * (jetzt - ziel);
        if (Math.abs(jetzt - ziel) < 0.4 && Math.abs(l.abw) < 0.12) return;
        gesangStopp();
    }
    const vorlauf = 0.03;
    const r = Math.pow(2, gesangTon / 12);   // Puffer sind um r gedehnt
    const l = { quellen: [], ctxStart: ctx.currentTime + vorlauf, pos: ziel + vorlauf * tempo, abw: 0 };
    for (const n of namen) {
        const b = gesangPuffer[n];
        if (!b) continue;
        const q = ctx.createBufferSource();
        q.buffer = b;
        q.playbackRate.value = r;
        q.connect(gesang[n].gain);
        if (l.pos / tempo * r < b.duration) q.start(l.ctxStart, Math.max(0, l.pos / tempo * r));
        l.quellen.push(q);
    }
    gesangLauf = l;
}

/** Ansicht aktualisieren (alle Stimmen oder nur die ausgewählten). */
function updateView() {
    if (!api.score) return;

    const btn = document.getElementById('soloBtn');
    btn.classList.toggle('active', isSoloView);
    nurKnopfZeigen();

    let tracksToRender = trackMap.allMusicalTracks;
    const istKanon = kanonAngabe() > 0 && api.score.tracks.filter(t => /^Einsatz \d$/.test(spurName(t))).length > 1;
    if (istKanon) {
        // Kanon (@dd 20261208): eine Notenzeile (Einsatz 1 = die Melodie, dazu ein Ostinato), die anderen
        // Einsätze laufen als Markierungen darüber (kanonMarken)
        tracksToRender = tracksToRender.filter(t => /^(Einsatz 1|Ostinato)/.test(spurName(t)));
    } else if (isSoloView && activeTracks.size > 0) {
        tracksToRender = tracksToRender.filter(t =>
            activeTracks.has(trackMap.trackToIndex.get(t))
        );
    }
    systemTexteVerteilen(tracksToRender[0]);
    stimmenVerbinden(tracksToRender.length > 1);
    api.renderTracks(tracksToRender);
    setTimeout(adjustContentPadding, 50);
}

/**
 * Mehrere Stimmen optisch zu einem System verbinden: Klammer über alle Stimmen,
 * Taktstriche grau gestrichelt durch die Lücken (alphaTab BarLineGlyph, gepatcht),
 * zwischen den Systemen mehr Luft als zwischen den Stimmen. Dazu ein sanftes Band
 * hinter jedem zweiten System (systemBaender). Eine Stimme allein: wie bisher.
 */
// Taktstrich zwischen den Stimmen (gezeichnet in alphaTab_v1_8_1.js, BarLineGlyph.paint):
// deckkraft 0 = unsichtbar … 255 = schwarz wie der normale Taktstrich (70 ≈ 27 %),
// strich = Länge eines Strichs, luecke = Abstand dazwischen (Pixel bei 100 % Zoom)
globalThis.tvStrichZwischen = { deckkraft: 99, strich: 3, luecke: 4 };
let mehrStimmig = false;
function stimmenVerbinden(mehr) {
    mehrStimmig = mehr;
    api.score.stylesheet.bracketExtendMode = mehr ? 2 : 1;   // GroupSimilarInstruments : GroupStaves
    api.score.stylesheet.extendBarLines = mehr;
    const d = api.settings.display;
    d.systemPaddingTop = d.systemPaddingBottom = mehr ? 30 : 10;
    d.trackStaffPaddingBetween = mehr ? 0 : 5;
}

function systemBaender() {
    const box = document.getElementById('alphaTab');
    box.querySelectorAll('.sys-band').forEach(e => e.remove());
    const lookup = api.renderer && api.renderer.boundsLookup;
    const flaeche = box.querySelector('.at-surface');
    if (!mehrStimmig || !lookup || !flaeche) return;
    const ab = box.getBoundingClientRect(), fb = flaeche.getBoundingClientRect();
    const dx = fb.left - ab.left, dy = fb.top - ab.top;
    lookup.staffSystems.forEach((s, i) => {
        if (i % 2) return;
        const v = s.visualBounds, band = document.createElement('div');
        band.className = 'sys-band';
        band.style.left = (dx + v.x - 14) + 'px';
        band.style.top = (dy + v.y - 10) + 'px';
        band.style.width = (v.w + 28) + 'px';
        band.style.height = (v.h + 20) + 'px';
        box.appendChild(band);
    });
}

/* Systemtexte ("flehend", "strahlend"): MuseScore druckt sie nur über der obersten
   Zeile, alphaTab hängt sie deshalb nur an die oberste Stimme (Markierung
   tvSystemText aus der alphaTab-Anpassung). Je Systemtext merken, welcher Schlag in
   jeder Stimme an derselben Stelle steht, damit er immer über der obersten
   angezeigten Stimme erscheint. */
let systemTexte = [];

function systemTexteSammeln(tracks) {
    systemTexte = [];
    if (!tracks.length) return;
    const quelle = tracks[0];
    quelle.staves[0].bars.forEach((bar, takt) => bar.voices[0].beats.forEach(schlag => {
        if (!schlag.tvSystemText || !schlag.text) return;
        const ziele = new Map();
        for (const t of tracks) {
            const beats = t.staves[0].bars[takt]?.voices[0]?.beats || [];
            // Schlag, der an dieser Stelle klingt (oder zuletzt davor begann)
            let ziel = null;
            for (const b of beats) if (b.playbackStart <= schlag.playbackStart) ziel = b;
            if (ziel) ziele.set(t, { schlag: ziel, eigen: t === quelle ? null : ziel.text });
        }
        systemTexte.push({ text: schlag.text, ziele });
    }));
}

function systemTexteVerteilen(obersteSpur) {
    for (const { text, ziele } of systemTexte) {
        for (const [t, z] of ziele) {
            z.schlag.text = t === obersteSpur ? (z.eigen ? z.eigen + ' ' + text : text) : z.eigen;
        }
    }
}

/* Neue Fassung („neu“): Zu einem Lied kann eine geänderte Fassung als eigene Datei
   liegen (index.html: data-neu an der Option, die Datei steht nicht in der Songwahl).
   Der Trainer lädt sie im Hintergrund, vergleicht Ton für Ton und tauscht beim
   Umschalten nur Tonhöhen und Vorzeichen aus: kein Neuladen, Position und
   Einstellungen bleiben. In den Noten steht über dem ersten geänderten Takt ein „neu“
   zum Umschalten, geänderte Takte bekommen bei neuer Fassung einen gelben Hauch.
   Takte mit anderem Rhythmus werden nicht getauscht (Hinweis in der Konsole). */
const NEU_KEY = 'chorTrainerNeu';
let variante = null;      // { tausch: [{ note, alt, neu }], takte: [{ track, index }], spuren: Set }
let varianteAn = false;

function neuGespeichert(song, an) {
    try {
        const m = JSON.parse(localStorage.getItem(NEU_KEY) || '{}');
        if (an === undefined) return !!m[song];
        m[song] = an;
        localStorage.setItem(NEU_KEY, JSON.stringify(m));
    } catch (e) { return false; }
}

async function varianteLaden(score) {
    variante = null;
    varianteAn = false;
    neuTakteMarkieren();
    const opt = document.getElementById('songSelect').selectedOptions[0];
    const datei = opt && opt.dataset.neu;
    // Neue Fassungen nur mit Chor-Login: ohne Login antwortet der Server mit der
    // Passwortabfrage, und die erscheint dann ungefragt beim Start
    if (!datei || !hatZugang) return;
    try {
        const antwort = await fetch(datei);
        if (!antwort.ok) return;
        // Gleiche Vorbereitung wie beim Lied selbst, damit die Stimmen zueinander passen
        const doc = new DOMParser().parseFromString(await antwort.text(), 'text/xml');
        createSoloAudioTracks(doc, document.getElementById('soundSelect').value);
        const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(doc));
        const neu = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings);
        if (api.score !== score) return;   // inzwischen ein anderes Lied
        variante = fassungenVergleichen(score, neu);
    } catch (e) {
        console.warn('Neue Fassung nicht lesbar:', datei, e);
        return;
    }
    if (!variante.tausch.length) { variante = null; return; }
    // Neue Fassung einmal layouten, damit tvHoehe den Überstand beider Fassungen kennt.
    // alphaTab layoutet ohne Worker synchron: das nächste render() ersetzt das Bild,
    // bevor der Browser zeichnet, es flackert also nichts.
    for (const x of variante.tausch) Object.assign(x.note, x.neu);
    api.render();
    for (const x of variante.tausch) Object.assign(x.note, x.alt);
    // neu zeichnen: reservierter Vorzeichen-Platz (tvPlatz) und Schildchen
    if (neuGespeichert(opt.value)) varianteUmschalten(true, false);
    else api.render();
}

function fassungenVergleichen(score, neu) {
    const ton = n => ({ octave: n.octave, tone: n.tone, accidentalMode: n.accidentalMode });
    const tausch = [], takte = [], spuren = new Set();
    score.tracks.forEach((t, ti) => {
        const nt = neu.tracks.find(x => x.name === t.name);
        if (!nt) return;
        t.staves.forEach((st, si) => st.bars.forEach((bar, bi) => {
            const nbar = nt.staves[si] && nt.staves[si].bars[bi];
            if (!nbar) return;
            const liste = [];
            let passt = true;
            bar.voices.forEach((v, vi) => {
                const nv = nbar.voices[vi];
                if (!nv || nv.beats.length !== v.beats.length) { passt = false; return; }
                v.beats.forEach((b, i) => {
                    const nb = nv.beats[i];
                    if (nb.duration !== b.duration || nb.dots !== b.dots || nb.notes.length !== b.notes.length) { passt = false; return; }
                    b.notes.forEach((n, k) => {
                        const nn = nb.notes[k];
                        if (nn.octave !== n.octave || nn.tone !== n.tone || nn.accidentalMode !== n.accidentalMode)
                            liste.push({ note: n, alt: ton(n), neu: ton(nn) });
                    });
                });
            });
            if (!passt) { console.warn('Neue Fassung: anderer Rhythmus, nicht getauscht:', t.name, 'Takt', bi + 1 + taktOffset); return; }
            if (!liste.length) return;
            tausch.push(...liste);
            takte.push({ track: t, index: bi });
            spuren.add(ti);
        }));
    });
    // In den geänderten Takten reserviert jeder Schlag aller Stimmen Platz für ein
    // Vorzeichen (alphaTab-Anpassung tvPlatz), damit beim Umschalten nichts verrutscht
    const indizes = new Set(takte.map(k => k.index));
    for (const t of score.tracks) for (const st of t.staves) for (const i of indizes) {
        const bar = st.bars[i];
        if (!bar) continue;
        for (const v of bar.voices) for (const b of v.beats) b.tvPlatz = true;
        bar.tvHoehe = { top: 0, bottom: 0 };   // Zeilenhöhe: größter Überstand beider Fassungen
    }
    return { tausch, takte, spuren };
}

function varianteUmschalten(an = !varianteAn, merken = true) {
    if (!variante) return;
    varianteAn = an;
    for (const x of variante.tausch) Object.assign(x.note, an ? x.neu : x.alt);
    neuTakteMarkieren();
    if (merken) neuGespeichert(document.getElementById('songSelect').value, an);
    // Wiedergabe mit den getauschten Tönen neu aufbauen, an derselben Stelle weiter
    const warAn = api.playerState === 1;
    const tick = api.tickPosition;
    if (warAn) api.pause();
    api.loadMidiForScore();
    updateTrackVolumes();
    api.tickPosition = tick;
    if (warAn) setTimeout(() => api.play(), 50);
    // Neu zeichnen leert kurz die Notenfläche, der Browser scrollt dann nach oben:
    // Scrollposition halten, damit man am Takt bleibt und wiederholt vergleichen kann
    const y = window.scrollY;
    api.render();
    window.scrollTo(0, y);
    requestAnimationFrame(() => window.scrollTo(0, y));
}

/** „neu“ über dem ersten Takt jeder geänderten Stelle und (bei neuer Fassung) gelb
    hinterlegte Takte; nach jedem Zeichnen und nach jedem Umschalten. */
function neuTakteMarkieren() {
    taktWahlZeigen();   // gewählter Takt: gleiche Anlässe zum Neusetzen
    const box = document.getElementById('alphaTab');
    box.querySelectorAll('.neu-takt, .neu-marke').forEach(e => e.remove());
    const lookup = api.renderer && api.renderer.boundsLookup;
    const flaeche = box.querySelector('.at-surface');
    if (!variante || !lookup || !flaeche) return;
    const ab = box.getBoundingClientRect(), fb = flaeche.getBoundingClientRect();
    const dx = fb.left - ab.left, dy = fb.top - ab.top;
    const indizes = new Set(variante.takte.map(k => k.index));
    for (const sys of lookup.staffSystems) for (const mb of sys.bars) {
        const i = mb.index;
        if (!indizes.has(i)) continue;
        // Schildchen am Anfang jeder zusammenhängenden Stelle (und am Zeilenanfang)
        if (!indizes.has(i - 1) || mb === sys.bars[0]) {
            const r = mb.realBounds;
            const marke = document.createElement('span');
            marke.className = 'neu-marke' + (varianteAn ? ' an' : '');
            marke.textContent = 'neu';
            marke.setAttribute('role', 'button');
            marke.setAttribute('aria-pressed', varianteAn);
            marke.title = varianteAn ? 'Neue Fassung (antippen: alte Fassung)' : 'Alte Fassung (antippen: neue Fassung)';
            // rechts neben der Taktnummer: über dem ersten Schlag (Zeilenanfang: hinter dem Schlüssel)
            const erster = mb.bars[0] && mb.bars[0].beats[0];
            marke.style.left = (dx + (erster ? erster.realBounds.x : r.x + 30)) + 'px';
            marke.style.top = (dy + r.y - 12) + 'px';
            // Antippen schaltet nur um: kein Positionssprung, Einstellungen bleiben offen
            ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend']
                .forEach(t => marke.addEventListener(t, e => e.stopPropagation()));
            marke.addEventListener('click', e => { e.stopPropagation(); varianteUmschalten(); });
            box.appendChild(marke);
        }
        if (!varianteAn) continue;
        for (const bb of mb.bars) {
            if (!variante.takte.some(k => k.track === bb.bar.staff.track && k.index === bb.bar.index)) continue;
            const r = bb.realBounds;
            const d = document.createElement('div');
            d.className = 'neu-takt';
            d.style.cssText = `left:${dx + r.x}px;top:${dy + r.y}px;width:${r.w}px;height:${r.h}px`;
            box.appendChild(d);
        }
    }
}

/** Solo-Ansicht (1 Zeile) umschalten. */
function toggleSoloView() {
    isSoloView = !isSoloView;
    updateView();
    saveSettings();
}

/* --- Hintergrund-Lautstärke (Schieber "Andere Stimmen") --- */

/** Lautstärke der anderen Stimmen als Faktor; ganz links (MIN_DB) = stumm. */
function bgAmplitude() {
    return currentDb <= MIN_DB ? 0 : Math.pow(10, currentDb / 20);
}

function setBgVolume(db) {
    currentDb = Math.max(MIN_DB, Math.min(MAX_DB, Number(db)));
    updateBgDisplay();
    updateTrackVolumes();
    if (kanonInfo) kanonStandMerken();
    saveSettings();
}

function updateBgDisplay() {
    const amp = bgAmplitude();
    const text = amp > 0 ? Math.round(amp * 100) + ' %' : 'stumm';
    document.getElementById('volDisplay').innerText = text;
    // Chor-Regler: Mitsänger wachsen mit der dB-Stellung von Punkten (stumm) bis zur
    // Größe der eigenen Stimme (alle gleich laut); Wert in der Blase beim Ziehen
    const chor = document.getElementById('chorRegler');
    if (chor) {
        const pegel = (currentDb - MIN_DB) / (MAX_DB - MIN_DB);
        const s = 0.18 + 0.82 * pegel;
        chor.querySelectorAll('.mit').forEach(g => {
            const x = Number(g.dataset.x);
            g.setAttribute('transform', `translate(${x} 31) scale(${s}) translate(${-x} -31)`);
            g.style.opacity = 0.45 + 0.55 * pegel;
        });
        chor.setAttribute('aria-valuetext', text);
        document.getElementById('chorWert').innerText = 'Andere ' + text;
    }
}

/* --- Loop (nutzt AlphaTab's native isLooping-Property) --- */
function toggleLoop() {
    if (kanonInfo) {
        kanonLoop = !kanonLoop;
        kanonStandMerken();
        loopAnwenden();
        return;
    }
    isLooping = !isLooping;
    loopAnwenden();
    document.getElementById('loopBtn').classList.toggle('active', isLooping);
    saveSettings();
}

/* --- Einzählen: alphaTab spielt vor jedem Start Metronom-Klicks ---
   Ein Takt oder zwei Viertel. Art und Startschlag reisen über die Lautstärke in den
   Audio-Worker (alphaTab_v1_8_1.js, TotalVokal-Anpassung): 0.8 + 0.1 bei zwei Vierteln
   + (Startschlag + 20 × Sechzehntel nach dem Schlag)/1000; dort wird mit voller
   Lautstärke gespielt. Liegt der Start zwischen zwei Schlägen (Ruhe: „3 und“), klickt
   das Metronom den Schlag davor noch mit. Startschlag und Teil setzt
   einzaehlVorbereiten() direkt vor dem Start. */
function einzaehlCode(startSchlag, teil = 0) {
    return 0.8 + (countInArt === '2v' ? 0.1 : 0) + (Math.min(startSchlag, 15) + 20 * teil) / 1000;
}

function countInAnwenden() {
    api.countInVolume = isCountIn ? einzaehlCode(0) : 0;
    const gewaehlt = isCountIn ? countInArt : 'aus';
    document.querySelectorAll('#countInSeg button').forEach(b => {
        b.classList.toggle('active', b.dataset.art === gewaehlt);
        b.setAttribute('aria-checked', b.dataset.art === gewaehlt);
    });
}

// 'aus' schaltet Einzählen ab, 'takt' oder '2v' schaltet es mit dieser Länge ein
function setCountInArt(art) {
    isCountIn = art !== 'aus';
    if (isCountIn) countInArt = art;
    countInAnwenden();
    saveSettings();
}

/* --- Einzählen sichtbar: Strich bleibt am Taktanfang, große Zahl zählt vor ---
   Eigener Cursor-Handler wie alphaTabs Standard (Strich gleitet zum nächsten Schlag),
   nur hält er die Bewegung zurück, solange eingezählt wird, und startet sie mit dem
   ersten Ton. Die Einzähl-Klicks kommen als Metronom-Ereignisse (midiEventsPlayed,
   mit Schlagnummer). positionChanged meldet alphaTab erst, wenn das Lied selbst läuft:
   daran ist das Ende des Einzählens zu erkennen. Anzeige: 1 Takt im 4/4 = 1 2 3 4 ►,
   2 × ¼ = 3 4 ► (die letzten zwei Schläge vor dem Einsatz), danach nichts. */
const ZUM_NAECHSTEN_SCHLAG = 1;   // alphaTab: MidiTickLookupFindBeatResultCursorMode.ToNextBext
let einzaehlPhase = false;
let einzaehlRest = null;          // zurückgehaltene Bewegung: [beatCursor, x, dauer]
let einzaehlTaktart = 4;          // Schläge pro Takt beim Start (Dauer für den Zeitgeber)

api.customCursorHandler = {
    onAttach() { },
    onDetach() { },
    placeBarCursor(barCursor, beatBounds) {
        const b = beatBounds.barBounds.masterBarBounds.visualBounds;
        barCursor.setBounds(b.x, b.y, b.w, b.h);
    },
    placeBeatCursor(beatCursor, beatBounds, startBeatX) {
        const b = beatBounds.barBounds.masterBarBounds.visualBounds;
        beatCursor.transitionToX(0, startBeatX);
        beatCursor.setBounds(startBeatX, b.y, 1, b.h);
    },
    transitionBeatCursor(beatCursor, beatBounds, startBeatX, nextBeatX, duration, cursorMode) {
        // Wie alphaTab: zum doppelten Abstand in doppelter Zeit, damit der Strich nicht hängt
        const f = cursorMode === ZUM_NAECHSTEN_SCHLAG ? 2 : 1;
        const ziel = startBeatX + (nextBeatX - startBeatX) * f;
        if (einzaehlPhase) einzaehlRest = [beatCursor, ziel, duration * f];
        else beatCursor.transitionToX(duration * f, ziel);
    }
};

api.midiEventsPlayedFilter = [alphaTab.midi.MidiEventType.AlphaTabMetronome];

// Kreis links über dem Startpunkt (Strich), schwarze Zahl.
// text '' = ausblenden (mit Ausblenden, wenn ausblenden gesetzt)
let einzaehlOrt = null;          // [x, y] des Kreises, beim Start des Einzählens festgelegt
let einzaehlZeit = null;         // Sicherheits-Zeitgeber für das Ende des Einzählens
function einzaehlZahl(text, ausblenden = false) {
    let el = document.getElementById('einzaehlZahl');
    if (!text) {
        if (!el) return;
        if (ausblenden) { el.classList.add('weg'); setTimeout(() => { if (el.classList.contains('weg')) el.hidden = true; }, 700); }
        else el.hidden = true;
        return;
    }
    if (!el) {
        el = document.createElement('div');
        el.id = 'einzaehlZahl';
        el.setAttribute('aria-live', 'assertive');
        document.body.appendChild(el);
    }
    if (!einzaehlOrt) {
        const strich = document.querySelector('.at-cursor-beat');
        const takt = document.querySelector('.at-cursor-bar');
        const s = strich ? strich.getBoundingClientRect() : null;
        const t = takt ? takt.getBoundingClientRect() : null;
        const x = s && s.height ? s.left : innerWidth / 2;
        const y = t && t.height ? t.top : (s && s.height ? s.top : innerHeight / 3);
        const kopf = document.querySelector('.topbar').getBoundingClientRect().bottom;
        einzaehlOrt = [Math.max(4, x - 64), Math.max(kopf + 4, y - 64)];
    }
    el.style.left = einzaehlOrt[0] + 'px';
    el.style.top = einzaehlOrt[1] + 'px';
    el.textContent = text;
    el.classList.remove('weg');
    el.hidden = false;
}

function einzaehlEnde() {
    einzaehlPhase = false;
    clearTimeout(einzaehlZeit);
    if (einzaehlRest) {
        const [cursor, x, dauer] = einzaehlRest;
        einzaehlRest = null;
        cursor.transitionToX(dauer, x);
    }
}

// Länge eines Viertels in ms beim aktuellen Tempo
function viertelMs() {
    return 60000 / ((aktuellesTempo || 120) * (api.playbackSpeed || 1));
}

api.playerStateChanged.on(args => {
    if (args.state === 1 && isCountIn) {
        einzaehlPhase = true;
        einzaehlRest = null;
        einzaehlOrt = null;
        const start = startSchlagBerechnen();
        einzaehlTaktart = start.taktart;
        // Startstelle ins Bild holen (der Strich bewegt sich ja noch nicht, alphaTab scrollt sonst erst später)
        api.scrollToCursor();
        // Falls das Signal "Lied läuft" ausbleibt: Strich nach der Einzähl-Dauer trotzdem freigeben
        const schlaege = (countInArt === '2v' ? 2 : einzaehlTaktart) + (start.teil ? 1 : 0);
        clearTimeout(einzaehlZeit);
        einzaehlZeit = setTimeout(() => { if (einzaehlPhase) einzaehlEnde(); }, schlaege * viertelMs() + 800);
    } else if (args.state !== 1) {
        einzaehlPhase = false;
        einzaehlRest = null;
        clearTimeout(einzaehlZeit);
        einzaehlZahl('');
    }
});

api.midiEventsPlayed.on(args => {
    if (!einzaehlPhase) return;
    for (const e of args.events) {
        if (e.type !== alphaTab.midi.MidiEventType.AlphaTabMetronome) continue;
        // Jeder Klick trägt den Schlag, auf den er fällt (alphaTab-Anpassung): Start auf 3
        // mit 2 × ¼ = „1 2“, mit 1 Takt = „3 4 1 2“; Start auf 1 mit 2 × ¼ = „3 4“
        einzaehlZahl(String(e.metronomeNumerator + 1));
    }
});

// BPM-Anzeige folgt Tempowechseln im Stück
api.playerPositionChanged.on(e => {
    const mb = api.tickCache && api.tickCache.masterBars.find(m => m.start <= e.currentTick && e.currentTick < m.end);
    const t = mb ? tempoJeTakt[mb.masterBar.index] : undefined;
    if (t && t !== aktuellesTempo) {
        aktuellesTempo = t;
        updateBpmDisplay();
    }
});

// Erster Ton: ► einen Schlag lang stehen lassen, dann ausblenden
api.playerPositionChanged.on(() => {
    if (!einzaehlPhase) return;
    einzaehlEnde();
    einzaehlZahl('►');
    setTimeout(() => { if (!einzaehlPhase) einzaehlZahl('', true); }, viertelMs());
});

// Gesang folgt dem Player (nach den Einzähl-Handlern oben, damit einzaehlPhase stimmt)
api.playerPositionChanged.on(e => gesangFolgen(e.currentTime));
api.playerStateChanged.on(() => gesangFolgen());

/* --- Vollbild: nur Noten, Leisten weg --- */
function toggleVollbild(an) {
    const on = document.body.classList.toggle('vollbild', an);
    toggleSheet(false);
    // Echtes Vollbild, wo der Browser es kann (Android, Desktop); iPhone blendet nur die Leisten aus
    try {
        if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) {
            document.documentElement.requestFullscreen().catch(() => { });
        } else if (!on && document.fullscreenElement) {
            document.exitFullscreen().catch(() => { });
        }
    } catch (e) { }
    setTimeout(adjustContentPadding, 50);
}

// Vollbild per Browser verlassen (Esc, Zurück-Geste) → Leisten wieder zeigen
document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('vollbild')) toggleVollbild(false);
});

/* --- Einstellungsblatt --- */
function toggleSheet(an) {
    const offen = document.body.classList.toggle('sheet-open', an);
    if (offen) {
        const sheet = document.getElementById('sheet');
        sheet.classList.toggle('scrollt', sheet.scrollHeight > sheet.clientHeight + 2);
    }
}

/*
 * Blatt per Griff bewegen (Handy):
 * - Strich oben am Blatt (oder Überschrift) nach unten ziehen → Blatt folgt dem
 *   Finger und schließt ab 60px; weniger federt zurück.
 * - Griff oben an der Spielerleiste nach oben ziehen oder antippen → Blatt öffnet.
 */
(() => {
    const sheet = document.getElementById('sheet');
    let start = null;
    /* Finger (wie die Blätter von iOS): Das Blatt scrollt überall selbst (touch-action
       pan-y). Steht es ganz oben und zieht man nach unten, folgt es dem Finger und
       schließt ab 60px, egal wo man ansetzt. Klang-Leiste und Eingabefelder ausgenommen. */
    let t = null;
    sheet.addEventListener('touchstart', e => {
        t = null;
        if (e.touches.length !== 1 || e.target.closest('.chips, input')) return;
        const p = e.touches[0];
        t = { x: p.clientX, y: p.clientY, dy: 0, aktiv: false,
              oben: sheet.scrollTop <= 0 || !!e.target.closest('.grab, .sheet-head') };
    }, { passive: true });
    sheet.addEventListener('touchmove', e => {
        if (!t) return;
        const p = e.touches[0], dy = p.clientY - t.y, dx = p.clientX - t.x;
        if (!t.aktiv) {
            if (Math.hypot(dx, dy) < 8) return;
            if (!(t.oben && dy > 0 && Math.abs(dy) > Math.abs(dx))) { t = null; return; }   // normal scrollen
            t.aktiv = true;
            sheet.style.transition = 'none';
        }
        e.preventDefault();
        t.dy = Math.max(0, dy);
        sheet.style.transform = 'translateY(' + t.dy + 'px)';
    }, { passive: false });
    const touchEnde = () => {
        if (!t) return;
        const war = t.aktiv, zu = t.dy > 60;
        t = null;
        if (!war) return;
        sheet.style.transition = '';
        sheet.style.transform = '';
        if (zu) toggleSheet(false);
    };
    sheet.addEventListener('touchend', touchEnde);
    sheet.addEventListener('touchcancel', touchEnde);

    // Maus/Stift: Ziehen auf freier Fläche (Finger siehe oben)
    sheet.addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch') return;
        if (e.target.closest('button, .swipe-box, .chips, a, input')) return;
        if (sheet.classList.contains('scrollt') && !e.target.closest('.grab, .sheet-head')) return;
        start = { y: e.clientY, dy: 0 };
        sheet.setPointerCapture(e.pointerId);
        sheet.style.transition = 'none';
    });
    sheet.addEventListener('pointermove', e => {
        if (!start) return;
        start.dy = Math.max(0, e.clientY - start.y);
        sheet.style.transform = 'translateY(' + start.dy + 'px)';
    });
    const ende = () => {
        if (!start) return;
        const zu = start.dy > 60;
        start = null;
        sheet.style.transition = '';
        sheet.style.transform = '';
        if (zu) toggleSheet(false);
    };
    sheet.addEventListener('pointerup', ende);
    sheet.addEventListener('pointercancel', ende);

    /* Ganze Spielerleiste: nach oben wischen öffnet das Blatt. Die Leiste hat
       touch-action:none, die Geste geht also nie an die Noten weiter. Kein
       PointerCapture, damit Tipps auf Knöpfe normal ankommen. Tempo-Feld und
       Takt-Feld haben eigene Gesten und sind ausgenommen. */
    const player = document.getElementById('player');
    let w = null;
    player.addEventListener('pointerdown', e => {
        if (e.target.closest('.swipe-box, input, #playerGrab, #metronomeBtn')) return;
        w = { x: e.clientX, y: e.clientY };
    });
    window.addEventListener('pointermove', e => {
        if (!w) return;
        const hoch = w.y - e.clientY;
        if (hoch > 30 && hoch > Math.abs(e.clientX - w.x)) { w = null; klickSperre = true; toggleSheet(true); }
    });
    window.addEventListener('pointerup', () => { w = null; });
    // Endet das Wischen auf einem Knopf, soll der nicht auch noch auslösen
    let klickSperre = false;
    window.addEventListener('click', e => {
        if (!klickSperre) return;
        klickSperre = false;
        if (player.contains(e.target)) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    window.addEventListener('pointerdown', () => { klickSperre = false; }, true);
    window.addEventListener('pointercancel', () => { w = null; });

    const griff = document.getElementById('playerGrab');
    let g = null;
    griff.addEventListener('pointerdown', e => {
        g = { y: e.clientY, offen: false };
        griff.setPointerCapture(e.pointerId);
    });
    griff.addEventListener('pointermove', e => {
        if (g && !g.offen && g.y - e.clientY > 25) { g.offen = true; toggleSheet(true); }
    });
    griff.addEventListener('pointerup', e => {
        if (g && !g.offen && Math.abs(g.y - e.clientY) < 10) toggleSheet(true);  // antippen
        g = null;
    });
    griff.addEventListener('pointercancel', () => { g = null; });
})();

/* --- Beispielaufnahme (data-mp3 am Song) --- */

/** Knopf zeigen/verstecken je nach Song; beim Songwechsel Aufnahme stoppen und zuklappen. */
function updateHoerprobe() {
    const opt = document.getElementById('songSelect').selectedOptions[0];
    const mp3 = opt && opt.dataset.mp3;
    const box = document.getElementById('hoerprobe');
    const audio = document.getElementById('hpAudio');
    audio.pause();
    box.classList.remove('offen');
    document.getElementById('hpText').innerText = 'Aufnahme anhören';
    box.hidden = !mp3;
    if (mp3 && !audio.src.endsWith('/' + mp3)) audio.src = mp3;
    if (mp3) {
        // Gespeicherter Dateiname nach dem Songtitel, z.B. "Bereit.mp3"
        const dl = document.getElementById('hpDl');
        dl.href = mp3;
        dl.download = opt.text.replace(/^🔒\s*/, '').trim() + '.mp3';
    }
    setTimeout(adjustContentPadding, 0);
}

/** Player auf- und zuklappen; beim Aufklappen gleich abspielen. */
function toggleHoerprobe() {
    const box = document.getElementById('hoerprobe');
    const audio = document.getElementById('hpAudio');
    const offen = box.classList.toggle('offen');
    document.getElementById('hpText').innerText = offen ? 'Aufnahme schließen' : 'Aufnahme anhören';
    if (offen) audio.play().catch(() => { });
    else audio.pause();
    setTimeout(adjustContentPadding, 0);
}

// Aufnahme und Trainer spielen nie gleichzeitig
document.getElementById('hpAudio').addEventListener('play', () => {
    if (api.playerState === 1) api.pause();
});

/* --- Klang-Chips aus dem (versteckten) Auswahlfeld aufbauen --- */
function buildSoundChips() {
    const select = document.getElementById('soundSelect');
    const box = document.getElementById('soundChips');
    box.innerHTML = '';
    Array.from(select.options).forEach(o => {
        const chip = document.createElement('button');
        chip.className = 'chip' + (o.value === select.value ? ' active' : '');
        if (o.value === 'gesang') chip.classList.add('chip-neu');
        // Gesang bleibt gewählt, auch bei Liedern ohne Aufnahme: dort klingt "Duu"
        if (o.value === 'gesang' && !gesangOrdner()) {
            chip.classList.add('blass');
            chip.title = 'Für dieses Lied gibt es noch keinen Gesang, es klingt „Duu“';
        }
        chip.innerText = o.text;
        chip.onclick = () => {
            if (select.value === o.value) return;
            select.value = o.value;
            box.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c === chip));
            loadSelectedSong();
            // Gesang gewählt: die Spuren gleich auch für offline speichern
            if (o.value === 'gesang' && offlineMoeglich()) setTimeout(() => offlineJetztSpeichern(), 3000);
        };
        box.appendChild(chip);
    });
}

/* --- Metronom --- */
function toggleMetronome(btn) {
    const isOn = btn.classList.toggle('active');
    api.metronomeVolume = isOn ? metronomLaut : 0;
    if (!isOn) pendel.ruhe();   // aus = Pendel steht; an = es schwingt mit der nächsten Positionsmeldung
    saveSettings();
}

// Lautstärke in Prozent, 5-%-Schritte von 50 bis 100 %. 100 % = Faktor 3 (kurz vor Übersteuern),
// 50 % = Faktor 1,5 (früher der Standard)
const METRO_MAX = 3, METRO_PROZENT_MIN = 50, METRO_PROZENT_MAX = 100, METRO_SCHRITT = 5;

function metroProzentSetzen(p, speichern = true) {
    p = Math.max(METRO_PROZENT_MIN, Math.min(METRO_PROZENT_MAX, Math.round(p / METRO_SCHRITT) * METRO_SCHRITT));
    metroProzent = p;
    metronomLaut = METRO_MAX * p / 100;
    if (document.getElementById('metronomeBtn').classList.contains('active')) api.metronomeVolume = metronomLaut;
    metroWertZeigen();
    if (speichern) saveSettings();
}

function metroWertZeigen() {
    document.getElementById('metroWert').innerText = 'Metronom ' + metroProzent + ' %';
}

// Ein Klick zum Vorhören (Lied steht): Taktart plus ein Ereignis eine Achtel später,
// der Sequencer setzt daraus genau einen Metronomschlag (bei kürzerem Ende spielt er nichts)
function metroKlick() {
    try {
        const m = alphaTab.midi;
        const datei = new m.MidiFile();
        datei.addEvent(new m.TimeSignatureEvent(0, 0, 4, 2, 24, 8));
        datei.addEvent(new m.AlphaTabRestEvent(0, 480, 0));
        api.player.playOneTimeMidiFile(datei);
    } catch (e) { console.warn('Metronom-Vorhören', e); }
}

/* Metronom-Knopf: kurz tippen = an/aus. Wischen wie beim Tempo (rechts/oben lauter,
   links/unten leiser, 18 px je 5-%-Schritt, 50 – 100 %), der Wert steht dabei in der Blase.
   Beim Wischen ist es an und zu hören: läuft das Lied, mit dem Lied, sonst klickt es im
   Tempo zur Probe. Am Rechner Pfeiltasten. */
(() => {
    const knopf = document.getElementById('metronomeBtn');
    let g = null;
    const ende = () => {
        if (!g) return;
        clearInterval(g.takt);
        if (g.takt && api.playerState !== 1) pendel.ruhe();
        knopf.classList.remove('dragging');
        g = null;
    };
    knopf.addEventListener('pointerdown', e => {
        g = { x: e.clientX, y: e.clientY, p: metroProzent, zieht: false };
        knopf.setPointerCapture(e.pointerId);
    });
    knopf.addEventListener('pointermove', e => {
        if (!g) return;
        // Maustaste schon los, aber kein pointerup angekommen (Chrome am Mac): Ziehen beenden,
        // sonst läuft die Lautstärke mit der Maus weiter
        if (e.pointerType === 'mouse' && e.buttons === 0) { ende(); return; }
        if (!g.zieht) {
            if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return;
            // Wischen beginnt: an, Blase zeigen, steht das Lied, im Tempo zur Probe klicken
            g.zieht = true;
            knopf.classList.add('dragging', 'active');
            audioBereit();
            api.metronomeVolume = metronomLaut;
            saveSettings();
            if (api.playerState !== 1) {
                const probe = () => { metroKlick(); pendel.klick(); };
                probe();
                g.takt = setInterval(probe, viertelMs());
            }
        }
        const d = (e.clientX - g.x) - (e.clientY - g.y);
        const ziel = g.p + Math.round(d / 18) * METRO_SCHRITT;
        if (ziel !== metroProzent) metroProzentSetzen(ziel);
    });
    knopf.addEventListener('pointerup', () => {
        if (g && !g.zieht) toggleMetronome(knopf);
        ende();
    });
    knopf.addEventListener('pointercancel', ende);
    knopf.addEventListener('lostpointercapture', ende);
    // Tastatur: Enter/Leertaste an/aus, Pfeiltasten lauter/leiser
    knopf.addEventListener('click', e => { if (e.detail === 0) toggleMetronome(knopf); });
    knopf.addEventListener('keydown', e => {
        const n = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (!n) return;
        metroProzentSetzen(metroProzent + n * METRO_SCHRITT);
        e.preventDefault();
    });
})();

/* Pendel im Metronom-Knopf: schwingt beim Abspielen im Schlag, auf jedem Schlag ganz
   außen (wie ein echtes Metronom), hin und her im Wechsel. Steht das Lied, gleitet es in die
   Ruhelage. Der Schlag kommt aus der Position (Tick, zwischen den Meldungen mit dem Tempo
   hochgerechnet), beim Einzählen und beim Vorhören aus den Klicks. Gezählt wird durch das
   ganze Stück (Tick / Schlaglänge), damit das Pendel über Taktgrenzen hinweg weiter wechselt.
   Mit „Bewegung reduzieren“ im System bleibt es stehen, ebenso bei ausgeschaltetem Metronom
   (auch beim Einzählen). */
const pendel = (() => {
    const arm = document.getElementById('metroArm');
    const knopf = document.getElementById('metronomeBtn');
    const AUSSCHLAG = 28;               // Grad nach jeder Seite
    const still = matchMedia('(prefers-reduced-motion: reduce)');
    let anker = null;                   // { schlag, zeit, proMs }: Schlag (mit Bruchteil) zur Zeit
    let bild = 0;

    function malen() {
        bild = 0;
        if (!anker) return;
        // höchstens anderthalb Schläge vorausrechnen, falls Meldungen ausbleiben
        const s = anker.schlag + Math.min((performance.now() - anker.zeit) * anker.proMs, 1.5);
        arm.style.transform = 'rotate(' + (AUSSCHLAG * Math.cos(Math.PI * s)).toFixed(1) + 'deg)';
        bild = requestAnimationFrame(malen);
    }

    function ruhe() {
        anker = null;
        cancelAnimationFrame(bild);
        bild = 0;
        if (!arm) return;
        arm.classList.add('ruhe');
        arm.style.transform = '';
    }

    function setzen(schlag, proMs) {
        if (!arm || still.matches) return;
        if (!knopf.classList.contains('active')) { if (anker) ruhe(); return; }
        anker = { schlag, zeit: performance.now(), proMs };
        arm.classList.remove('ruhe');
        if (!bild) bild = requestAnimationFrame(malen);
    }

    // Takt an einer Stelle: Schlaglänge in Ticks (nach dem Nenner) und Schläge je Takt
    function taktAn(tick) {
        const mb = api.tickCache && api.tickCache.masterBars.find(m => m.start <= tick && tick < m.end);
        const nenner = mb ? mb.masterBar.timeSignatureDenominator : 4;
        return { mb, laenge: 3840 / nenner, zaehler: mb ? mb.masterBar.timeSignatureNumerator : 4 };
    }

    // Schläge je ms beim aktuellen Tempo (Tempo gilt für Viertel)
    const proMs = laenge => 960 / laenge / viertelMs();

    let startTick = 0;                  // wo das Lied beim Start stand (Ziel des Einzählens)

    return {
        start() { startTick = api.tickPosition; },
        position(tick) {
            if (api.playerState !== 1) return;
            const t = taktAn(tick);
            setzen(tick / t.laenge, proMs(t.laenge));
        },
        // Einzähl-Klick mit seinem Schlag im Takt (0 = erster): liegt so viele Schläge vor dem
        // Startschlag, dass das Pendel ohne Sprung ins Lied übergeht (Start auf 3 mit einem
        // Takt: Klicks 3 4 1 2 = vier, drei, zwei, ein Schlag davor)
        einzaehlKlick(nummer) {
            const t = taktAn(startTick);
            const beimStart = t.mb ? Math.round((startTick - t.mb.start) / t.laenge) : 0;
            const davor = ((beimStart - nummer) % t.zaehler + t.zaehler) % t.zaehler || t.zaehler;
            setzen(Math.round(startTick / t.laenge) - davor, proMs(t.laenge));
        },
        // Vorhör-Klick (Lied steht): einfach zum nächsten Schlag weiter
        klick() {
            const s = anker ? Math.round(anker.schlag) + 1 : 0;
            setzen(s, 1 / viertelMs());
        },
        ruhe
    };
})();

api.playerStateChanged.on(args => { if (args.state === 1) pendel.start(); else pendel.ruhe(); });
api.playerPositionChanged.on(e => pendel.position(e.currentTick));
api.midiEventsPlayed.on(args => {
    if (!einzaehlPhase) return;
    for (const e of args.events) {
        if (e.type === alphaTab.midi.MidiEventType.AlphaTabMetronome) pendel.einzaehlKlick(e.metronomeNumerator);
    }
});

/* --- Tempo --- */
const MIN_BPM = 24;      // langsamstes Übetempo in BPM

const MIN_FACTOR = 0.25;  // Tempo geht von 25 % …
const MAX_FACTOR = 1.5;   // … bis 150 %

function adjustTempo(delta) {
    setTempoFactor(currentTempoFactor + delta);
}

function setTempoFactor(f) {
    // Untergrenze zusätzlich 24 BPM, damit langsame Stücke nicht zum Stillstand kommen
    const minFactor = Math.max(MIN_FACTOR, Math.min(0.5, MIN_BPM / baseTempo));
    currentTempoFactor = Math.round(Math.max(minFactor, Math.min(MAX_FACTOR, f)) * 100) / 100;
    api.playbackSpeed = currentTempoFactor;
    gesangTempoGeaendert();
    updateBpmDisplay();
    saveSettings();
}

/**
 * Wischfläche: nach rechts oder oben mehr, nach links oder unten weniger,
 * je `px` Pixel ein Schritt. Antippen von ‹ oder › (data-step) = ein Schritt.
 * Am Rechner Pfeiltasten.
 * apply(startwert, schritte) setzt den neuen Wert, getValue() liefert den aktuellen.
 */
function makeSwipe(box, getValue, apply, px = 18) {
    if (!box) return;
    // Im Einstellungsblatt nur waagerecht: senkrechtes Wischen scrollt das Blatt
    // (CSS touch-action: pan-y), damit beim Scrollen kein Wert verstellt wird
    const nurWaagerecht = !!box.closest('#sheet');
    if (nurWaagerecht) px = Math.max(px, 30);
    let start = null;
    box.addEventListener('pointerdown', e => {
        const chev = e.target.closest('[data-step]');
        start = { x: e.clientX, y: e.clientY, v: getValue(), moved: false,
                  step: chev ? Number(chev.dataset.step) : 0 };
        box.setPointerCapture(e.pointerId);
        box.classList.add('dragging');
    });
    box.addEventListener('pointermove', e => {
        if (!start) return;
        if (e.pointerType === 'mouse' && e.buttons === 0) { ende(); return; }   // Taste los ohne pointerup
        // Im Blatt entscheidet die erste Bewegung: senkrecht = scrollen, der Regler bleibt
        if (nurWaagerecht && !start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8
            && Math.abs(e.clientY - start.y) > Math.abs(e.clientX - start.x)) {
            start = null; box.classList.remove('dragging'); return;
        }
        const d = nurWaagerecht ? e.clientX - start.x : (e.clientX - start.x) - (e.clientY - start.y);
        if (Math.abs(d) > 6) start.moved = true;
        if (start.moved) apply(start.v, Math.round(d / px));
    });
    const ende = () => { start = null; box.classList.remove('dragging'); };
    box.addEventListener('pointerup', () => {
        if (start && !start.moved && start.step) apply(getValue(), start.step);
        ende();
    });
    box.addEventListener('pointercancel', ende);
    box.addEventListener('lostpointercapture', ende);
    box.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { apply(getValue(), 1); e.preventDefault(); }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { apply(getValue(), -1); e.preventDefault(); }
    });
}

// Tempo: 5-%-Schritte
makeSwipe(document.getElementById('tempoBox'), () => currentTempoFactor, (f0, n) => {
    const ziel = Math.round((f0 + n * 0.05) * 100) / 100;
    if (ziel !== currentTempoFactor) setTempoFactor(ziel);
});

/* --- Tonhöhe (@dd 20261208): Wiedergabe ±6 Halbtöne höher oder tiefer, 0 = wie notiert ---
   Nur der Klang wandert (für alle, die tiefer oder höher singen wollen). Die Noten bleiben, wie sie
   geschrieben sind: alphaTab verschiebt die Wiedergabe über staff.transpositionPitch, und
   displayTranspositionPitch gleicht genau das im Notenbild wieder aus, Tonart und Vorzeichen bleiben.
   Der Gesang folgt beim Abspielen (gesangVorbereiten / gesangFolgen). Gilt für alle Lieder. */
const TON_KEY = 'chorTrainerTon';
let ton = Math.max(-6, Math.min(6, parseInt(localStorage.getItem(TON_KEY), 10) || 0));

/** Tonhöhe auf die geladene Partitur legen (Originalwerte bleiben in _ton* gemerkt). */
function tonAufScore(score) {
    if (!score) return;
    score.tracks.forEach(t => t.staves.forEach(st => {
        if (st._tonTp === undefined) st._tonTp = st.transpositionPitch;
        if (st._tonDtp === undefined) st._tonDtp = st.displayTranspositionPitch;
        st.transpositionPitch = st._tonTp - ton;          // Klang: +ton Halbtöne
        st.displayTranspositionPitch = st._tonDtp + ton;  // Notenbild: zurückgerechnet, bleibt wie notiert
    }));
}

/** Anzeige: Zahl (−6…+6), rot, wenn nicht wie notiert. */
function tonAnzeigen() {
    const box = document.getElementById('tonBox');
    if (!box) return;
    document.getElementById('tonWert').textContent = ton > 0 ? '+' + ton : ton < 0 ? '−' + (-ton) : '0';
    box.classList.toggle('verschoben', ton !== 0);
    box.setAttribute('aria-valuenow', ton);
}

function tonSetzen(n) {
    n = Math.max(-6, Math.min(6, n));
    if (n === ton) return;
    ton = n;
    localStorage.setItem(TON_KEY, String(ton));
    tonAnzeigen();
    if (!api.score) return;
    tonAufScore(api.score);
    tonAnzeigen();
    // Wiedergabe neu aufbauen, an derselben Stelle weiter (wie beim Umschalten der Fassung)
    const warAn = api.playerState === 1;
    const tick = api.tickPosition;
    if (warAn) api.pause();
    api.loadMidiForScore();
    updateTrackVolumes();
    api.tickPosition = tick;
    if (Object.keys(gesang).length) gesangVorbereiten(api.playbackSpeed || 1);
    if (warAn) setTimeout(() => api.play(), 50);
    const y = window.scrollY;
    api.render();
    window.scrollTo(0, y);
    requestAnimationFrame(() => window.scrollTo(0, y));
}

makeSwipe(document.getElementById('tonBox'), () => ton, (t0, n) => tonSetzen(t0 + n), 24);

// Zweimal schnell auf die Zahl (nicht auf ‹ ›): zurück auf 0
(() => {
    const box = document.getElementById('tonBox');
    let letzt = 0, start = null;
    box.addEventListener('pointerdown', e => { start = e.target.closest('[data-step]') ? null : { x: e.clientX, y: e.clientY }; });
    box.addEventListener('pointerup', e => {
        if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) { letzt = 0; return; }
        const jetzt = Date.now();
        if (jetzt - letzt < 450) { letzt = 0; tonSetzen(0); } else letzt = jetzt;
    });
})();
tonAnzeigen();

// Tempo direkt eingeben: zweimal schnell auf die Tempo-Zahl tippen (nicht auf ‹ ›)
// öffnet ein Feld für BPM als ganze Zahl. Enter oder daneben tippen übernimmt, Esc bricht ab.
(() => {
    const box = document.getElementById('tempoBox');
    let letzt = 0, start = null;
    box.addEventListener('pointerdown', e => {
        start = e.target.closest('[data-step], .tempo-eingabe') ? null : { x: e.clientX, y: e.clientY };
    });
    box.addEventListener('pointerup', e => {
        if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) { letzt = 0; return; }
        const jetzt = Date.now();
        if (jetzt - letzt < 450) { letzt = 0; tempoEingeben(); } else letzt = jetzt;
    });
})();

function tempoEingeben() {
    const box = document.getElementById('tempoBox');
    if (box.querySelector('.tempo-eingabe')) return;
    const feld = document.createElement('input');
    feld.className = 'tempo-eingabe';
    feld.type = 'text';
    feld.inputMode = 'numeric';
    feld.pattern = '[0-9]*';
    feld.autocomplete = 'off';
    feld.setAttribute('aria-label', 'Tempo in BPM');
    feld.value = Math.round(aktuellesTempo * currentTempoFactor);
    let fertig = false;
    const schliessen = uebernehmen => {
        if (fertig) return;
        fertig = true;
        const bpm = parseInt(feld.value, 10);
        // Grenzen (24 BPM bzw. 25-150 %) setzt setTempoFactor
        if (uebernehmen && bpm > 0) setTempoFactor(bpm / aktuellesTempo);
        feld.remove();
    };
    // Tasten und Tipps im Feld nicht an Leertaste-Play, Pfeil-Regler oder Wischen weitergeben
    feld.addEventListener('keydown', e => {
        e.stopPropagation();
        if (e.key === 'Enter') schliessen(true);
        if (e.key === 'Escape') schliessen(false);
    });
    feld.addEventListener('pointerdown', e => e.stopPropagation());
    feld.addEventListener('blur', () => schliessen(true));
    box.appendChild(feld);
    feld.focus();
    feld.select();
}

// Andere Stimmen: feine 2-dB-Schritte, ganz links stumm
/* Andere Stimmen als Chor-Regler, bedient wie das Metronom: nur das Symbol.
   Tippen = stumm bzw. zurück auf die vorige Lautstärke. Ziehen (rechts/oben lauter,
   links/unten leiser, 10 px je 2-dB-Schritt, ganzer Weg 200 px): die Mitsänger im
   Symbol wachsen und schrumpfen mit, der Wert steht dabei in einer Blase. */
(() => {
    const knopf = document.getElementById('chorRegler');
    let vorher = -20;     // Lautstärke vor dem Stummschalten
    let g = null;
    knopf.addEventListener('pointerdown', e => {
        g = { x: e.clientX, y: e.clientY, db: currentDb, zieht: false };
        knopf.setPointerCapture(e.pointerId);
    });
    knopf.addEventListener('pointermove', e => {
        if (!g) return;
        if (e.pointerType === 'mouse' && e.buttons === 0) { ende(); return; }   // Taste los ohne pointerup
        const d = (e.clientX - g.x) - (e.clientY - g.y);
        if (!g.zieht && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 6) return;
        g.zieht = true;
        knopf.classList.add('dragging');
        const ziel = Math.max(MIN_DB, Math.min(MAX_DB, g.db + Math.round(d / 10) * DB_STEP));
        if (ziel !== currentDb) setBgVolume(ziel);
    });
    const ende = () => { g = null; knopf.classList.remove('dragging'); };
    knopf.addEventListener('pointerup', () => {
        if (g && !g.zieht) {
            if (currentDb > MIN_DB) { vorher = currentDb; setBgVolume(MIN_DB); }
            else setBgVolume(vorher);
        }
        ende();
    });
    knopf.addEventListener('pointercancel', ende);
    knopf.addEventListener('lostpointercapture', ende);
    knopf.addEventListener('keydown', e => {
        const n = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (!n) return;
        setBgVolume(Math.max(MIN_DB, Math.min(MAX_DB, currentDb + n * DB_STEP)));
        e.preventDefault();
    });
})();

makeSwipe(document.getElementById('volBox'), () => currentDb, (d0, n) => {
    const ziel = Math.max(MIN_DB, Math.min(MAX_DB, d0 + n * DB_STEP));
    if (ziel !== currentDb) setBgVolume(ziel);
}, 24);

// Notengröße: 10-%-Schritte
makeSwipe(document.getElementById('zoomBox'), () => currentScale, (z0, n) => {
    const ziel = Math.round(Math.max(0.4, Math.min(2.5, z0 + n * 0.1)) * 10) / 10;
    if (ziel !== currentScale) setZoom(ziel);
}, 30);

// Liedtext: 2er-Schritte
makeSwipe(document.getElementById('textBox'), () => currentTextSize, (t0, n) => {
    const ziel = Math.max(8, Math.min(40, t0 + n * 2));
    if (ziel !== currentTextSize) setTextSize(ziel);
}, 30);

function updateBpmDisplay() {
    const pct = Math.round(currentTempoFactor * 100);
    const bpm = Math.round(aktuellesTempo * currentTempoFactor);
    document.getElementById('tempoShort').innerText = pct + ' %';
    document.getElementById('bpmDisplay').innerText = bpm + ' BPM';
}

/* --- Text-/Lyrics-Größe anpassen --- */
let renderTimer = null;

/** Neu zeichnen, aber erst wenn 250ms lang keine weitere Änderung kam (Wischen). */
function renderBald() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(() => {
        api.settings.display.scale = currentScale;
        applyTextFont();
        api.updateSettings();
        api.render();
        saveSettings();
    }, 250);
}

function setTextSize(px) {
    currentTextSize = Math.max(8, Math.min(40, px));
    document.getElementById('textSizeDisplay').innerText = currentTextSize;
    renderBald();
}

function adjustTextSize(delta) {
    setTextSize(currentTextSize + delta);
}

/**
 * Font-Objekt für Lyrics und Directions setzen, Vortragstexte im Verhältnis dazu.
 * Prüft, welche NotationElements in dieser alphaTab-Version verfügbar sind.
 */
function applyTextFont() {
    try {
        const font = new alphaTab.model.Font('Arial', currentTextSize);
        const fonts = api.settings.display.resources.elementFonts;
        if (fonts.set) {
            fonts.set(alphaTab.NotationElement.EffectLyrics, font);
            if (alphaTab.NotationElement.EffectDirections !== undefined)
                fonts.set(alphaTab.NotationElement.EffectDirections, font);
            if (alphaTab.NotationElement.EffectWords !== undefined)
                fonts.set(alphaTab.NotationElement.EffectWords, font);
            // Vortragstexte (flehend, strahlend): etwas größer als der Liedtext, kursiv
            fonts.set(alphaTab.NotationElement.EffectText, new alphaTab.model.Font(
                'Georgia, serif', Math.round(currentTextSize * 1.15),
                alphaTab.model.FontStyle.Italic, alphaTab.model.FontWeight.Bold));
        } else {
            const fontStr = currentTextSize + 'px Arial, sans-serif';
            fonts.effectLyrics = fontStr;
            fonts.effectWords = fontStr;
            fonts.effectDirections = fontStr;
        }
    } catch (e) { console.error("Font adjustment failed", e); }
}

/* --- Noten-Zoom anpassen --- */
function setZoom(scale) {
    currentScale = Math.max(0.4, Math.min(2.5, scale));
    document.getElementById('zoomDisplay').innerText = Math.round(currentScale * 100) + "%";
    renderBald();
}

function adjustZoom(delta) {
    setZoom(currentScale + delta);
}

/* --- Play/Pause mit AudioContext-Workaround --- */

// Stimmen-Lautstärken gelten erst, wenn der Player die Noten geladen hat. Beim
// Seitenaufruf ist er oft noch nicht so weit, deshalb hier noch einmal setzen.
api.playerReady.on(() => {
    if (api.score) updateTrackVolumes();
});

/* --- Einzählen auf den Einsatz ---
   Beginnt der Starttakt ab der Startposition mit Pausen, rückt der Start auf den ersten
   Toneinsatz im selben Takt vor, und das Einzählen führt auf diesen Punkt hin
   (Bereit, Takt 1: Tenor ab Schlag 3, mit 2 × ¼ also „1 2 ►“). Gezählt werden die
   hörbaren Stimmen; sind die übrigen ganz stumm gestellt, nur die gewählten. Übergebundene
   Noten aus dem Vortakt sind kein Einsatz. Ohne Einsatz im Takt bleibt alles, wie es ist. */
// Takt und Schlag (0 = erster) an der aktuellen Position, Wiederholungen eingerechnet
function startSchlagBerechnen() {
    const tick = api.tickPosition;
    const lk = api.tickCache ? api.tickCache.masterBars.find(m => m.start <= tick && tick < m.end) : null;
    const mb = lk ? lk.masterBar : (api.score ? api.score.masterBars[0] : null);
    const n = mb ? mb.timeSignatureNumerator : 4;
    const schlagTicks = 960 * 4 / (mb ? mb.timeSignatureDenominator : 4);
    if (!lk) return { taktart: n, schlag: 0, teil: 0 };
    // Schlag und Rest in Sechzehnteln des Schlags (0 = auf dem Schlag, 2 = „und“)
    const pos = (tick - lk.start) / schlagTicks;
    let schlag = Math.floor(pos + 0.01), teil = Math.round((pos - schlag) * 4);
    if (teil >= 4) { schlag++; teil = 0; }
    return { taktart: n, schlag: schlag % n, teil };
}

// Direkt vor dem Start: auf den Einsatz vorrücken, Startschlag an den Audio-Worker geben
function einzaehlVorbereiten() {
    if (!isCountIn || api.playerState === 1) return;
    einsatzVorruecken();
    const s = startSchlagBerechnen();
    api.countInVolume = einzaehlCode(s.schlag, s.teil);
}

function einsatzVorruecken() {
    if (!isCountIn || !api.score || !api.tickCache || api.playerState === 1) return;
    const tick = api.tickPosition;
    const lk = api.tickCache.masterBars.find(m => m.start <= tick && tick < m.end);
    if (!lk) return;
    const ab = tick - lk.start;                 // Position im Takt
    const idx = lk.masterBar.index;
    const nurGewaehlte = activeTracks.size > 0 && bgAmplitude() === 0;
    let erster = Infinity;
    for (const t of trackMap.allMusicalTracks) {
        if (nurGewaehlte && !activeTracks.has(trackMap.trackToIndex.get(t))) continue;
        for (const st of t.staves) {
            const bar = st.bars[idx];
            if (!bar) continue;
            for (const v of bar.voices) {
                for (const b of v.beats) {
                    if (b.isRest || !b.notes.length || b.notes.every(n => n.isTieDestination)) continue;
                    if (b.playbackStart >= ab - 1 && b.playbackStart < erster) erster = b.playbackStart;
                }
            }
        }
    }
    if (erster !== Infinity && erster > ab) api.tickPosition = lk.start + erster;
}

// Audio freischalten; nur aus einem Tipp/Klick heraus aufrufen (Browser-Regel)
function audioBereit() {
    // iPhone/iPad: Web-Audio wie eine Musik-App ausgeben, damit der Lautlos-Schalter
    // (bzw. die Aktionstaste) den Trainer nicht stumm schaltet (Safari ab iOS 17)
    try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
    } catch (e) { }
    if (api.player && typeof api.player.ensureContext === 'function') {
        api.player.ensureContext();
    } else if (api.player && api.player.main) {
        api.player.main.ensureContext();
    }
    // Gesang: eigener Audio-Kontext, braucht ebenfalls den Tipp zum Starten
    if (gesangCtx && gesangCtx.state === 'suspended') gesangCtx.resume();
}

// abHier: an der gesetzten Stelle starten (Doppeltipp auf eine Note), nicht am Taktanfang
function handlePlayClick(abHier = false) {
    // Jeder Start beginnt am Taktanfang: mitten im Takt angehalten, geht es von der Eins
    // dieses Takts los (mit Einzählen auf den ersten Einsatz, wenn eingestellt)
    if (api.playerState !== 1 && api.tickCache) {
        const t = api.tickPosition;
        const lk = api.tickCache.masterBars.find(m => m.start <= t && t < m.end);
        if (abHier !== true && lk && t > lk.start) api.tickPosition = lk.start;
        // Mit Bereich nie davor oder dahinter: ein verschobener Bereich beginnt mitten im Takt.
        // Ohne Loop ist hinter dem Bereich erlaubt (dort lief es weiter)
        if (bereich && (api.tickPosition < bereich.start || (bereichLoop && api.tickPosition >= bereich.ende)))
            api.tickPosition = bereich.start;
        // Mit gewählter Strophe (ohne Bereich) nur in ihr
        const sb = !bereich && strophe ? strophenBereiche[strophe - 1] : null;
        if (sb && (api.tickPosition < sb.start || api.tickPosition >= sb.ende)) api.tickPosition = sb.start;
    }
    if (api.score) updateTrackVolumes();
    document.getElementById('hpAudio').pause();
    audioBereit();
    einzaehlVorbereiten();
    setTimeout(() => api.playPause(), 50);
}

/* --- Play-Button Highlight bei Wiedergabe --- */
api.playerStateChanged.on(args => {
    ['playBtn', 'fsPlay', 'sheetPlay'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) btn.classList.toggle('active', args.state === 1);
    });
});

/* --- Tipps in die Noten ---
   alphaTabs eigene Auswahl ist aus (enableUserInteraction: false), sie springt beim
   Loslassen sofort. Der Trainer regelt es selbst:
   - Tipp irgendwo in einen Takt: der Takt ist gewählt (roter Rahmen). Steht das Lied,
     steht der Strich danach am Taktanfang. Läuft es, blendet der Klang aus, und am
     nächsten Taktstrich geht es im selben Schlag mit dem gewählten Takt weiter.
   - Tipp auf eine Note bei stehendem Lied: nur die Note erklingt (auch aus einer
     stummen Stimme), Takt und Strich bleiben, wo sie sind.
   - Doppeltipp: ab Anfang dieses Takts abspielen, auf eine Note ab dieser Note, mit
     Einzählen nach Einstellung, auch wenn das Lied schon läuft. Die Nummer kommt außerdem ins Takt-Feld (für „Go“).
   - Bereich: Takt antippen, dann Shift-Klick auf einen anderen Takt, oder mit der Maus
     von einem Takt zum anderen ziehen. Diese Takte werden der Abspielbereich (Rahmen),
     neben Play erscheint ein Loop-Knopf. Ein einfacher Tipp hebt den Bereich auf. */
let tippBeat = null;
let tippOrt = null;         // [x, y] des letzten Tipps auf der Notenfläche
let tippShift = false;      // Shift beim letzten Tipp gedrückt (Bereich bis hier)
let anker = null;           // zuletzt angetippter Takt: Anfang für Shift-Klick
let letzterTipp = null;     // { t, idx } des letzten Tipps, für den Doppeltipp
let sprung = null;          // anstehender Sprung im Audio-Worker: { ziel, zeit }
let noteZeit = null;
let neustartLaeuft = false;

// Ort merken, bevor alphaTab den Tipp bekommt (Erfassungsphase)
el.addEventListener('pointerdown', e => {
    const f = el.querySelector('.at-surface');
    if (!f) return;
    const r = f.getBoundingClientRect();
    tippOrt = [e.clientX - r.left, e.clientY - r.top];
    tippShift = e.shiftKey;
}, true);
// Maus: keine Textauswahl und kein Bild-Ziehen beim Klicken und Ziehen in den Noten
// (sonst bricht der Browser das Ziehen ab, und Shift-Klick markiert Liedtext)
el.addEventListener('mousedown', e => {
    if (e.button === 0 && e.target.closest('.at-surface')) e.preventDefault();
}, true);
let tippAufgezogen = false; // beim Ziehen schon einmal über den Takt hinaus
api.beatMouseDown.on(beat => { tippBeat = beat; tippAufgezogen = false; });
// Beim Ziehen den Bereich schon zeigen (gestrichelt, bis losgelassen wird)
api.beatMouseMove.on(beat => {
    if (!tippBeat || !beat || (zug && zug.aktiv)) return;
    const a = tippBeat.voice.bar.index, b = beat.voice.bar.index;
    if (a !== b) tippAufgezogen = true;
    bereichVorschau = a === b ? null : { von: Math.min(a, b), bis: Math.max(a, b) };
    taktWahlZeigen();
});
api.beatMouseUp.on(beat => {
    const start = tippBeat;
    tippBeat = null;
    bereichVorschau = null;
    if (!start || !beat || !api.score || !api.tickCache) { taktWahlZeigen(); return; }
    const a = start.voice.bar.index, b = beat.voice.bar.index;
    if (a !== b) { anker = a; bereichSetzen(Math.min(a, b), Math.max(a, b)); return; }
    // Aufgezogen und im Anfangstakt losgelassen: doch kein Bereich, sonst bleibt alles
    if (tippAufgezogen) { taktWahlZeigen(); return; }
    if (tippShift) {
        const von = anker !== null ? anker : aktuellerTakt();
        if (von !== a) { bereichSetzen(Math.min(von, a), Math.max(von, a)); return; }
    }
    anker = a;
    const jetzt = Date.now();
    const doppelt = letzterTipp && jetzt - letzterTipp.t < 450 && letzterTipp.idx === a;
    letzterTipp = doppelt ? null : { t: jetzt, idx: a };
    const note = tippOrt && noteAmOrt(a, ...tippOrt);
    // Steht das Lied, erklingt eine angetippte Note nur; ein Bereich bleibt dabei stehen
    if (!doppelt && note && api.playerState !== 1) { noteSpielen(note); return; }
    if (bereich) bereichAufheben();
    if (doppelt) {
        abTaktSpielen(a, note);
    } else {
        taktWaehlen(a, note);
    }
});

/* Notenkopf am Tipp-Ort, in allen Stimmen des Takts. alphaTabs eigene Suche
   (noteMouseDown) kennt nur die oberste Notenzeile. Trefferfläche großzügig:
   der nächste Kopf im Umkreis von 14 px (bei 100 % Notengröße) zählt. */
function noteAmOrt(idx, x, y) {
    const lookup = api.renderer && api.renderer.boundsLookup;
    if (!lookup) return null;
    const radius = 14 * currentScale / 0.8;
    let beste = null, abstand = radius;
    for (const sys of lookup.staffSystems) for (const mb of sys.bars) {
        if (mb.index !== idx) continue;
        for (const bb of mb.bars) for (const b of bb.beats) for (const nb of (b.notes || [])) {
            const r = nb.noteHeadBounds;
            const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h));
            const d = Math.hypot(dx, dy);
            if (d <= abstand) { abstand = d; beste = nb.note; }
        }
    }
    return beste;
}

// Anfang eines Takts in Ticks: beim ersten Durchlauf (Wiederholungen eingerechnet), mit
// gewählter Strophe in deren Durchgang (Tipp, Go und Bereich bleiben in der Strophe)
function taktStart(idx) {
    const b = strophe ? strophenBereiche[strophe - 1] : null;
    if (b) {
        const lk = api.tickCache.masterBars.find(m => m.masterBar.index === idx && m.start >= b.start && m.start < b.ende);
        if (lk) return lk.start;
    }
    return api.tickCache.getMasterBarStart(api.score.masterBars[idx]);
}

function taktWaehlen(idx, note) {
    // Steht das Lied, erklingt eine angetippte Note nur; Takt und Strich bleiben
    if (note && api.playerState !== 1) { noteSpielen(note); return; }
    const ziel = taktStart(idx);
    taktWahl = idx;
    taktWahlZeigen();
    if (api.playerState === 1) {
        // Während des Einzählens gibt es noch keinen Takt, in dem man bleiben könnte
        if (einzaehlPhase) { sprungAbbrechen(); neuStarten(ziel); }
        else sprungPlanen(ziel);
        return;
    }
    sprungAbbrechen();
    api.tickPosition = ziel;
}

// Doppeltipp: ab Taktanfang spielen, auf eine Note ab dieser Note; Einzählen nach Einstellung
function abTaktSpielen(idx, note = null) {
    const ziel = taktStart(idx) + (note ? note.beat.playbackStart : 0);
    sprungAbbrechen();
    taktWahl = null;
    taktWahlZeigen();
    if (api.playerState !== 1) {
        api.tickPosition = ziel;
        handlePlayClick(!!note);
    } else if (isCountIn) {
        neuStarten(ziel);
    } else {
        api.tickPosition = ziel;
    }
}

// Läuft das Lied: anhalten, setzen, mit Einzählen neu starten
function neuStarten(ziel) {
    if (neustartLaeuft) return;
    neustartLaeuft = true;
    const weiter = args => {
        if (args.state !== 0) return;
        api.playerStateChanged.off(weiter);
        api.tickPosition = ziel;
        einzaehlVorbereiten();
        api.play();
        neustartLaeuft = false;
    };
    api.playerStateChanged.on(weiter);
    api.pause();
}

/* Sprung am nächsten Taktstrich macht der Audio-Worker auf das Sample genau
   (alphaTab-Anpassung tvSprung): ab dem Tipp keine neuen Töne, das Metronom tickt im
   Takt weiter, am Taktstrich geht es im Zieltakt weiter. Kommt der Tipp für diesen
   Taktstrich zu spät (der Worker rechnet dem Gehörten voraus), nimmt er den nächsten:
   ein Takt Metronom wie Einzählen. Ist der gewählte Takt ohnehin der nächste, läuft
   alles normal weiter. */
function sprungPlanen(ziel) {
    const tick = api.tickPosition;
    const takte = api.tickCache.masterBars;
    const i = takte.findIndex(m => m.start <= tick && tick < m.end);
    if (i < 0) { sprungAbbrechen(); api.tickPosition = ziel; return; }
    if (ziel === takte[i].end) { sprungAbbrechen(); return; }
    const worker = api.player && api.player.instance;
    if (!worker || !worker.tvSprung) { sprungAbbrechen(); api.tickPosition = ziel; return; }
    if (sprung) clearTimeout(sprung.zeit);
    sprung = { ziel, vonLk: takte[i], tick };
    worker.tvSprung({ abTicks: takte.slice(i, i + 3).map(m => m.end), zuTick: ziel, klick: metronomLaut });
    // Falls der Sprung ausbleibt (z.B. Liedende davor): Merker nach drei Takten freigeben
    const ms = (takte[Math.min(i + 2, takte.length - 1)].end - tick) / 960 * viertelMs();
    sprung.zeit = setTimeout(() => { sprung = null; }, ms + 1000);
}

// Anstehenden Sprung verwerfen; bei angehaltenem Lied trotzdem auf den Zieltakt
function sprungAbbrechen(anZiel = false) {
    const s = sprung;
    if (!s) return;
    sprung = null;
    clearTimeout(s.zeit);
    const worker = api.player && api.player.instance;
    if (worker && worker.tvSprung) worker.tvSprung(null);
    if (anZiel) api.tickPosition = s.ziel;
}

// Note anspielen; ihre Stimme dafür kurz auf volle Lautstärke (auch wenn sie stumm ist)
function noteSpielen(note) {
    audioBereit();
    document.getElementById('hpAudio').pause();
    api.changeTrackVolume([note.beat.voice.bar.staff.track], 1);
    // Die Transposition (Regler „Tonhöhe“) rechnet der Synthesizer je Kanal schon dazu. alphaTabs
    // playNote nähme sie zusätzlich in den Ton auf (doppelt so weit verschoben): beim Erzeugen kurz 0
    const st = note.beat.voice.bar.staff, tp = st.transpositionPitch;
    st.transpositionPitch = 0;
    try { api.playNote(note); } finally { st.transpositionPitch = tp; }
    clearTimeout(noteZeit);
    noteZeit = setTimeout(() => { if (api.playerState !== 1) updateTrackVolumes(); }, 4000);
}

/* Handy/Tablet: Bereich aufziehen. Lange (0,45 s) auf einen Takt drücken, bis der
   Rahmen (gestrichelt) erscheint, dann mit dem Finger zum letzten Takt ziehen und
   loslassen. Loslassen im Anfangstakt: doch kein Bereich. Bewegt sich der Finger
   vorher, scrollt die Seite wie gewohnt. Im bestehenden Rahmen gilt das nicht, dort
   verschiebt Ziehen den Bereich. */
(() => {
    let lp = null;
    const taktAm = (cx, cy) => {
        const f = el.querySelector('.at-surface');
        const lookup = api.renderer && api.renderer.boundsLookup;
        if (!f || !lookup) return null;
        const r = f.getBoundingClientRect();
        const beat = lookup.getBeatAtPos(cx - r.left, cy - r.top);
        return beat ? beat.voice.bar.index : null;
    };
    el.addEventListener('touchstart', e => {
        if (lp) clearTimeout(lp.zeit);
        lp = null;
        if (e.touches.length !== 1 || !api.score || !api.tickCache) return;
        const t = e.touches[0];
        // Im Rahmen gehört der Finger dem Verschieben (bzw. dem Rand), kein neuer Bereich
        if (bereich && bereichGriff(t.clientX, t.clientY)) return;
        lp = { x: t.clientX, y: t.clientY, aktiv: false };
        lp.zeit = setTimeout(() => {
            const idx = taktAm(lp.x, lp.y);
            if (idx === null) { lp = null; return; }
            lp.aktiv = true;
            lp.von = idx;
            tippBeat = null;   // alphaTabs Tipp beim Loslassen zählt nicht
            bereichVorschau = { von: idx, bis: idx };
            taktWahlZeigen();
            try { navigator.vibrate && navigator.vibrate(15); } catch (err) { }
        }, 450);
    }, { passive: true });
    el.addEventListener('touchmove', e => {
        if (!lp) return;
        const t = e.touches[0];
        if (!lp.aktiv) {
            if (Math.hypot(t.clientX - lp.x, t.clientY - lp.y) > 10) { clearTimeout(lp.zeit); lp = null; }
            return;
        }
        e.preventDefault();   // Finger zieht den Bereich, die Seite bleibt stehen
        const idx = taktAm(t.clientX, t.clientY);
        if (idx === null) return;
        bereichVorschau = { von: Math.min(lp.von, idx), bis: Math.max(lp.von, idx) };
        taktWahlZeigen();
    }, { passive: false });
    const ende = e => {
        if (!lp) return;
        clearTimeout(lp.zeit);
        const aktiv = lp.aktiv;
        const b = bereichVorschau;
        lp = null;
        if (!aktiv) return;
        // Kein Tipp hinterher: sonst hebt alphaTabs Klick den Bereich gleich wieder auf
        if (e.cancelable) e.preventDefault();
        bereichVorschau = null;
        // Im Anfangstakt losgelassen: doch kein Bereich, sonst bleibt alles
        if (!b || b.von === b.bis) { taktWahlZeigen(); return; }
        anker = b.von;
        bereichSetzen(b.von, b.bis);
    };
    el.addEventListener('touchend', ende, { passive: false });
    // Android: langes Drücken öffnet sonst unter Umständen ein Kontextmenü
    el.addEventListener('contextmenu', e => { if (lp) e.preventDefault(); });
    el.addEventListener('touchcancel', () => {
        if (lp) clearTimeout(lp.zeit);
        lp = null;
        if (bereichVorschau) { bereichVorschau = null; taktWahlZeigen(); }
    });
})();

// Takt an der Spielposition (Index), 0 wenn unbekannt
function aktuellerTakt() {
    const t = api.tickPosition;
    const lk = api.tickCache && api.tickCache.masterBars.find(m => m.start <= t && t < m.end);
    return lk ? lk.masterBar.index : 0;
}

/* Abspielbereich von Anfang bis Ende der Takte von..bis. Steht das Lied, steht der
   Strich danach am Bereichsanfang. Läuft es außerhalb, geht es am nächsten Taktstrich
   mit dem Bereichsanfang weiter (wie beim Tipp auf einen Takt). */
function bereichSetzen(von, bis) {
    sprungAbbrechen();
    taktWahl = null;
    const neu = !bereich;
    bereich = { start: taktStart(von), ende: taktStart(bis) + api.score.masterBars[bis].calculateDuration() };
    const takt = aktuellerTakt();
    if (neu) bereichLoop = BEREICH_LOOP_START;
    bereichAnwenden();
    loopAnwenden();
    // Neuer Bereich vor der Spielstelle: am nächsten Taktstrich hin (dahinter regelt bereichAnSpieler)
    if (api.playerState === 1 && takt < bereich.von) sprungPlanen(bereich.start);
}

/* Bereich { start, ende } in Ticks zeigen und (ohne nurZeigen) an alphaTab geben.
   Abgeleitet wird, was das Zeichnen braucht: erster und letzter Takt (von, bis) und die
   Stellen darin (vonAb, bisBis in Ticks ab Taktanfang). Nach dem Verschieben liegen
   Anfang und Ende auch mitten im Takt. Beim Ziehen nur zeigen, erst das Loslassen gilt. */
function bereichAnwenden(nurZeigen = false) {
    const lkBei = t => api.tickCache.masterBars.find(m => m.start <= t && t < m.end);
    const a = lkBei(bereich.start), e = lkBei(bereich.ende - 1);
    bereich.von = a.masterBar.index;
    bereich.vonAb = bereich.start - a.start;
    bereich.bis = e.masterBar.index;
    bereich.bisBis = bereich.ende - e.start;
    el.classList.add('mit-bereich');
    taktWahlZeigen();
    if (!nurZeigen) bereichAnSpieler();
}

/* Bereich an alphaTab geben. Steht das Lied, steht der Strich danach am Anfang. Läuft
   es, geht es ohne Bruch weiter (alphaTab-Anpassung: kein Sprung beim Setzen): liegt
   die Spielstelle im Bereich oder davor, spielt es einfach hinein. Liegt sie dahinter,
   gilt das Ende vorläufig erst am Ende des laufenden Takts: dort geht es am
   Bereichsanfang weiter, danach gilt das richtige Ende (playerFinished meldet den
   Rücksprung). Ohne Loop gilt das Liedende: am Bereichsende spielt es einfach weiter,
   der Bereich bleibt Startstelle. */
let bereichEndeVorlaeufig = false;
// vorlaeufigErlaubt = false: gleich das richtige Ende (nach dem Rücksprung ist die
// gemeldete Spielstelle noch die alte und taugt nicht zur Prüfung)
// strichHin = false: steht das Lied, bleibt der Strich, wo er ist (Loop umgeschaltet)
function bereichAnSpieler(vorlaeufigErlaubt = true, strichHin = true) {
    const range = new alphaTab.synth.PlaybackRange();
    const takte = api.tickCache.masterBars;
    range.startTick = bereich.start;
    range.endTick = (bereichLoop ? bereich.ende : takte[takte.length - 1].end) - 50;
    bereichEndeVorlaeufig = false;
    if (vorlaeufigErlaubt && api.playerState === 1 && !einzaehlPhase) {
        const t = api.tickPosition;
        const lk = api.tickCache.masterBars.find(m => m.start <= t && t < m.end);
        if (t >= range.endTick && lk) {
            range.endTick = lk.end - 50;
            bereichEndeVorlaeufig = true;
        }
    }
    api.playbackRange = range;
    if (api.playerState !== 1 && strichHin) api.tickPosition = bereich.start;
    stelleMerken();
}
api.playerFinished.on(() => {
    if (bereich && bereichEndeVorlaeufig) bereichAnSpieler(false);
});

/* Bereich verschieben, die Länge bleibt: in Vierteln (Ziehen im Rahmen, Pfeiltasten
   ← →). So rückt z.B. ein Auftakt mit hinein. Übergang bei laufendem Lied: siehe
   bereichAnSpieler. */
const BEREICH_SCHRITT = 960;   // Ticks: ein Viertel
function bereichVerschieben(schritte) {
    if (bereich && api.tickCache) bereichAuf(bereich.start + schritte * BEREICH_SCHRITT);
}

// Bereich mit gleicher Länge auf diesen Anfang (Ticks) legen, innerhalb des Lieds
function bereichAuf(start, nurZeigen = false) {
    const takte = api.tickCache.masterBars;
    const laenge = bereich.ende - bereich.start;
    start = Math.max(0, Math.min(takte[takte.length - 1].end - laenge, start));
    if (start === bereich.start) return;
    bereich.start = start;
    bereich.ende = start + laenge;
    bereichAnwenden(nurZeigen);
}

function bereichAufheben() {
    bereich = null;
    el.classList.remove('mit-bereich', 'bereich-greifbar', 'bereich-rand');
    stropheAnwenden(false);   // ohne Bereich gilt wieder die gewählte Strophe (oder das ganze Lied)
    loopAnwenden();
    taktWahlZeigen();
    stelleMerken();
}

// Loop: mit Bereich gilt der Knopf neben Play für den Bereich, ohne Bereich schaltet
// derselbe Knopf das ganze Lied (wie der Schalter in den Einstellungen). Aus: hell,
// an: rot. Die Wiederholungszeichen folgen dem Bereichs-Loop.
function loopAnwenden() {
    // Kanon: eigener Loop-Stand je Lied, Vorgabe an (ein Kanon lebt vom Rundlauf)
    const an = bereich ? bereichLoop : kanonInfo ? kanonLoop : isLooping;
    document.getElementById('loopBtn')?.classList.toggle('active', bereich ? isLooping : an);
    api.isLooping = an;
    const knopf = document.getElementById('bereichLoopBtn');
    if (knopf) {
        knopf.classList.toggle('active', an);
        knopf.setAttribute('aria-pressed', an);
        const was = bereich ? 'Bereich' : strophe ? 'Strophe' : 'Ganzes Lied';
        knopf.title = was + ' wiederholen an/aus';
        knopf.setAttribute('aria-label', was + ' wiederholen');
    }
    document.querySelectorAll('.wdh-zeichen').forEach(e => e.classList.toggle('an', bereichLoop));
}

function toggleBereichLoop() {
    if (!bereich) { toggleLoop(); return; }
    bereichLoop = !bereichLoop;
    loopAnwenden();
    // Loop aus: läuft es, geht es am Bereichsende weiter statt anzuhalten
    bereichAnSpieler(true, false);
}

/* Rotes Wiederholungszeichen im Notenstil als Overlay: Anfang ‖: am Bereichsanfang,
   Ende :‖ am Bereichsende. Dicker und dünner Strich über alle Notenzeilen, je Notenzeile
   zwei Punkte in den mittleren Zwischenräumen. Antippen schaltet den Loop um. */
// Breite des Zeichens bei Linienabstand sp (Maße wie in wdhZeichen)
function wdhBreite(sp) {
    return sp * 0.55 + sp * 0.35 + Math.max(1.2, sp * 0.16) + sp * 0.35 + 2 * sp * 0.27 + 2;
}

function wdhZeichen(box, dx, dy, sys, x, ende) {
    const zeilen = sys.bars[0].bars.map(bb => bb.realBounds);   // Notenzeilen (5 Linien)
    if (!zeilen.length) return;
    const sp = zeilen[0].h / 4;                                  // Linienabstand
    const oben = zeilen[0].y, unten = zeilen[zeilen.length - 1].y + zeilen[zeilen.length - 1].h;
    const dick = sp * 0.55, luft = sp * 0.35, duenn = Math.max(1.2, sp * 0.16), r = sp * 0.27;
    const breite = wdhBreite(sp);
    // Ende: Zeichen endet am Taktstrich; Anfang: beginnt dort
    const links = ende ? x - breite : x;
    const teile = [];
    const xs = ende ? [breite - dick, breite - dick - luft - duenn, 1 + r] : [0, dick + luft, dick + luft + duenn + luft + r];
    teile.push(`<rect x="${xs[0]}" y="0" width="${dick}" height="${unten - oben}"/>`);
    teile.push(`<rect x="${xs[1]}" y="0" width="${duenn}" height="${unten - oben}"/>`);
    for (const z of zeilen) for (const k of [1.5, 2.5])
        teile.push(`<circle cx="${xs[2]}" cy="${z.y - oben + k * sp}" r="${r}"/>`);
    const d = document.createElement('div');
    d.className = 'wdh-zeichen' + (bereichLoop ? ' an' : '');
    d.setAttribute('role', 'button');
    d.title = 'Bereich wiederholen an/aus';
    d.style.cssText = `left:${dx + links}px;top:${dy + oben}px;width:${breite}px;height:${unten - oben}px`;
    d.innerHTML = `<svg width="${breite}" height="${unten - oben}" viewBox="0 0 ${breite} ${unten - oben}">${teile.join('')}</svg>`;
    // Antippen schaltet nur um: kein Takt-Tipp darunter
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend']
        .forEach(t => d.addEventListener(t, e => e.stopPropagation()));
    d.addEventListener('click', e => { e.stopPropagation(); toggleBereichLoop(); });
    box.appendChild(d);
}

// Rahmen um den gewählten Takt bzw. den Bereich (über alle Stimmen, je Notenzeile
// ein Rahmen); nach jedem Zeichnen neu setzen
function taktWahlZeigen() {
    const box = document.getElementById('alphaTab');
    box.querySelectorAll('.takt-wahl, .wdh-zeichen').forEach(e => e.remove());
    const lookup = api.renderer && api.renderer.boundsLookup;
    const flaeche = box.querySelector('.at-surface');
    const b = bereichVorschau || bereich || (taktWahl !== null ? { von: taktWahl, bis: taktWahl } : null);
    if (!b || !lookup || !flaeche) return;
    const ab = box.getBoundingClientRect(), fb = flaeche.getBoundingClientRect();
    const dx = fb.left - ab.left, dy = fb.top - ab.top;
    for (const sys of lookup.staffSystems) {
        const takte = sys.bars.filter(mb => mb.index >= b.von && mb.index <= b.bis);
        if (!takte.length) continue;
        const erst = takte[0], letzt = takte[takte.length - 1];
        const r0 = erst.realBounds, r1 = letzt.realBounds;
        const sp = erst.bars[0].realBounds.h / 4;
        // Verschobener Bereich: Anfang und Ende mitten im Takt, vor der jeweiligen Note,
        // am Anfang mit Platz für das Wiederholungszeichen
        let x0 = r0.x, x1 = r1.x + r1.w;
        if (b === bereich && erst.index === b.von && b.vonAb > 0)
            x0 = xImTakt(erst, b.vonAb) - wdhBreite(sp) - 3;
        if (b === bereich && letzt.index === b.bis && b.bisBis < api.score.masterBars[b.bis].calculateDuration())
            x1 = xImTakt(letzt, b.bisBis) - 3;
        const d = document.createElement('div');
        d.className = 'takt-wahl' + (b === bereich ? ' bereich' : b === bereichVorschau ? ' bereich vorschau' : '');
        d.style.cssText = `left:${dx + x0}px;top:${dy + r0.y}px;width:${x1 - x0}px;height:${r0.h}px`;
        box.appendChild(d);
        // Wiederholungszeichen am gesetzten Bereich (nicht beim Ziehen)
        if (b !== bereich) continue;
        if (erst.index === b.von) {
            // Am Zeilenanfang hinter Schlüssel und Vorzeichen, sonst am Taktstrich
            const erster = !b.vonAb && erst === sys.bars[0] && erst.bars[0].beats[0];
            const x = erster ? Math.max(r0.x, erster.realBounds.x - sp * 3) : x0;
            wdhZeichen(box, dx, dy, sys, x, false);
        }
        if (letzt.index === b.bis)
            wdhZeichen(box, dx, dy, sys, x1, true);
    }
}

/* Stützpunkte eines Takts auf der Notenfläche: [Ticks ab Taktanfang, x], je Schlag der
   linke Rand (über alle Stimmen der früheste), dazu Taktanfang und Taktende */
function taktPunkte(mb) {
    const pkt = [];
    for (const bb of mb.bars) for (const be of bb.beats) pkt.push([be.beat.playbackStart, be.realBounds.x]);
    pkt.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    pkt.unshift([0, mb.realBounds.x]);
    pkt.push([api.score.masterBars[mb.index].calculateDuration(), mb.realBounds.x + mb.realBounds.w]);
    return pkt;
}

// x einer Stelle im Takt (Ticks ab Taktanfang); zwischen zwei Schlägen anteilig
function xImTakt(mb, ab) {
    const pkt = taktPunkte(mb);
    for (let i = 1; i < pkt.length; i++) {
        const [t0, x0] = pkt[i - 1], [t1, x1] = pkt[i];
        if (t1 < ab) continue;
        if (t1 === ab || t1 === t0) return x1;
        return x0 + (x1 - x0) * (ab - t0) / (t1 - t0);
    }
    return mb.realBounds.x + mb.realBounds.w;
}

// umgekehrt: Ticks ab Taktanfang an der Stelle x
function tickImTakt(mb, x) {
    const pkt = taktPunkte(mb);
    for (let i = 1; i < pkt.length; i++) {
        const [t0, x0] = pkt[i - 1], [t1, x1] = pkt[i];
        if (x > x1) continue;
        if (x1 <= x0 || t1 === t0) return t1;
        return t0 + (t1 - t0) * Math.max(0, x - x0) / (x1 - x0);
    }
    return pkt[pkt.length - 1][0];
}

/* Stelle im Lied (Ticks, erster Durchgang) am Ort x, y der Notenfläche. y wählt die
   Notenzeile; links oder rechts außerhalb geht es im Maß des Randtakts weiter, damit
   man über das Zeilenende hinaus ziehen kann. */
function tickAmOrt(x, y) {
    const lookup = api.renderer && api.renderer.boundsLookup;
    if (!lookup || !api.tickCache) return null;
    const sys = lookup.staffSystems.find(s => y >= s.realBounds.y && y < s.realBounds.y + s.realBounds.h);
    if (!sys || !sys.bars.length) return null;
    const erst = sys.bars[0], letzt = sys.bars[sys.bars.length - 1];
    const proPx = mb => api.score.masterBars[mb.index].calculateDuration() / mb.realBounds.w;
    if (x < erst.realBounds.x)
        return { idx: erst.index, tick: taktStart(erst.index) - (erst.realBounds.x - x) * proPx(erst) };
    const rechts = letzt.realBounds.x + letzt.realBounds.w;
    if (x >= rechts)
        return { idx: letzt.index, tick: taktStart(letzt.index) + api.score.masterBars[letzt.index].calculateDuration() + (x - rechts) * proPx(letzt) };
    const mb = sys.bars.find(b => x < b.realBounds.x + b.realBounds.w);
    return { idx: mb.index, tick: taktStart(mb.index) + tickImTakt(mb, x) };
}

/* --- Bereich ziehen ---
   Zwei Griffe, waagrecht gezogen, Raster ein Viertel:
   - Rand (Wiederholungszeichen, dicht am linken bzw. rechten Rahmenende): nur dieser Rand
     wandert, der Bereich wird länger oder kürzer (mindestens ein Viertel). Maus: ↔
   - Innen, auch auf einer Note: der ganze Bereich wandert, die Länge bleibt. Maus: Hand
   Außerhalb des Rahmens ziehen wählt wie immer einen neuen Bereich (ganze Takte).
   Nur die waagrechte Bewegung zählt. Erst ab 6 px (Finger 12 px) wird gezogen, vorher bleibt es ein
   normaler Tipp (Takt wählen, Note anspielen, Doppeltipp, Loop am Zeichen umschalten). Auf dem Handy
   scrollt senkrechtes Wischen weiter die Seite (touch-action pan-y, solange ein
   Bereich besteht). */
let zug = null;        // { griff, x0, y, tick0, start0, ende0, aktiv, id }
let zugEndeZeit = 0;   // Ende des letzten Ziehens: der Klick danach zählt nicht
const RAND_AUSSEN = 14, RAND_INNEN = 24;   // Greifbreite der Ränder in px

// Griff am Punkt (Bildschirm): 'anfang' / 'ende' (Rand), 'ganz' (innen) oder null
function bereichGriff(cx, cy) {
    const rahmen = [...document.querySelectorAll('.takt-wahl.bereich')];
    if (!rahmen.length) return null;
    const drin = (b, l, rr) => cx >= l && cx <= rr && cy >= b.top && cy <= b.bottom;
    const b0 = rahmen[0].getBoundingClientRect(), b1 = rahmen[rahmen.length - 1].getBoundingClientRect();
    if (drin(b0, b0.left - RAND_AUSSEN, b0.left + RAND_INNEN)) return 'anfang';
    if (drin(b1, b1.right - RAND_INNEN, b1.right + RAND_AUSSEN)) return 'ende';
    for (const rr of rahmen) {
        const b = rr.getBoundingClientRect();
        if (drin(b, b.left, b.right)) return 'ganz';
    }
    return null;
}

// Bereich auf start..ende (Ticks) setzen, innerhalb des Lieds, mindestens ein Viertel
function bereichGrenzen(start, ende, nurZeigen = false) {
    const takte = api.tickCache.masterBars;
    start = Math.max(0, start);
    ende = Math.min(takte[takte.length - 1].end, ende);
    if (ende - start < BEREICH_SCHRITT) return;
    if (start === bereich.start && ende === bereich.ende) return;
    bereich.start = start;
    bereich.ende = ende;
    bereichAnwenden(nurZeigen);
}

el.addEventListener('pointerdown', e => {
    zug = null;
    if (!bereich || e.button > 0 || !e.isPrimary) return;
    const griff = bereichGriff(e.clientX, e.clientY);
    if (!griff) return;
    const f = el.querySelector('.at-surface');
    if (!f) return;
    const r = f.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const ort = tickAmOrt(x, y);
    if (!ort) return;
    zug = { griff, x0: e.clientX, y, tick0: ort.tick, start0: bereich.start, ende0: bereich.ende, aktiv: false, id: e.pointerId };
}, true);

window.addEventListener('pointermove', e => {
    if (!zug || e.pointerId !== zug.id) return;
    if (!zug.aktiv) {
        if (Math.abs(e.clientX - zug.x0) < (e.pointerType === 'touch' ? 12 : 6)) return;
        zug.aktiv = true;
        // kein Takt-Tipp und keine Bereichsauswahl aus dieser Bewegung
        tippBeat = null;
        bereichVorschau = null;
        document.body.classList.add(zug.griff === 'ganz' ? 'bereich-zieht' : 'bereich-zieht-rand');
    }
    const f = el.querySelector('.at-surface');
    if (!f) return;
    const ort = tickAmOrt(e.clientX - f.getBoundingClientRect().left, zug.y);
    if (!ort) return;
    const d = Math.round((ort.tick - zug.tick0) / BEREICH_SCHRITT) * BEREICH_SCHRITT;
    // Beim Ziehen wandert nur der Rahmen; die Wiedergabe merkt erst das Loslassen
    if (zug.griff === 'ganz') bereichAuf(zug.start0 + d, true);
    else if (zug.griff === 'anfang') bereichGrenzen(zug.start0 + d, zug.ende0, true);
    else bereichGrenzen(zug.start0, zug.ende0 + d, true);
}, true);

function zugEnde() {
    if (zug && zug.aktiv) {
        zugEndeZeit = Date.now();
        document.body.classList.remove('bereich-zieht', 'bereich-zieht-rand');
        // Losgelassen: jetzt gilt der neue Bereich auch für die Wiedergabe
        if (bereich && (bereich.start !== zug.start0 || bereich.ende !== zug.ende0)) bereichAnSpieler();
    }
    zug = null;
}
window.addEventListener('pointerup', zugEnde, true);
window.addEventListener('pointercancel', zugEnde, true);
// Nach dem Ziehen kein Klick (das Wiederholungszeichen schaltete sonst den Loop um)
el.addEventListener('click', e => {
    if (Date.now() - zugEndeZeit < 300) { e.stopPropagation(); e.preventDefault(); }
}, true);
// Maus über dem Bereich: ↔ am Rand (Länge), Hand innen (verschieben)
el.addEventListener('mousemove', e => {
    if (zug) return;
    const griff = bereich ? bereichGriff(e.clientX, e.clientY) : null;
    el.classList.toggle('bereich-greifbar', griff === 'ganz');
    el.classList.toggle('bereich-rand', griff === 'anfang' || griff === 'ende');
});

// Sprung erledigt und Rahmen weg, sobald die Wiedergabe im gewählten Takt angekommen ist
api.playerPositionChanged.on(e => {
    if (api.playerState !== 1 || einzaehlPhase || !api.tickCache) return;
    const lk = api.tickCache.masterBars.find(m => m.start <= e.currentTick && e.currentTick < m.end);
    if (!lk) return;
    if (sprung) {
        // angekommen: im Zieltakt, und nicht bloß noch im Takt des Tipps (gleicher Takt
        // als Ziel zählt erst, wenn die Position zurückgesprungen ist)
        if (lk.start !== sprung.ziel || (lk === sprung.vonLk && e.currentTick >= sprung.tick)) return;
        clearTimeout(sprung.zeit);
        sprung = null;
    }
    if (taktWahl !== null && lk.masterBar.index === taktWahl) { taktWahl = null; taktWahlZeigen(); }
});

// Angehalten oder zu Ende, während ein Sprung ansteht: gleich auf den Zieltakt
api.playerStateChanged.on(args => {
    if (args.state !== 1) sprungAbbrechen(true);
});

/* --- Tipp in die Noten schließt die Einstellungen ---
   Nur ein echter Tipp (kaum bewegt, kurz). Wischen und Scrollen lassen das Blatt offen,
   damit man beim Verstellen von Noten- und Textgröße weiter zusehen kann. Beim Scrollen
   per Finger übernimmt der Browser und meldet pointercancel, das zählt nicht als Tipp. */
(() => {
    const noten = document.getElementById('alphaTab');
    let start = null;
    noten.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY, t: Date.now() }; });
    noten.addEventListener('pointerup', e => {
        if (!start) return;
        const tipp = Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10 && Date.now() - start.t < 500;
        start = null;
        if (tipp && document.body.classList.contains('sheet-open')) toggleSheet(false);
    });
    noten.addEventListener('pointercancel', () => { start = null; });
})();

/* --- Nach dem Laden eines Songs an der gemerkten Stelle beginnen, sonst oben (Titel sichtbar) --- */
api.renderFinished.on(() => { neuTakteMarkieren(); systemBaender(); });
// Weniger Noten als vorher (Nur gewählte zeigen, @dd 20261108: am iPhone blieb bei Bereit unten viel Weiß): ist die
// Seite kürzer geworden, nicht hinter ihrem Ende stehen bleiben
api.postRenderFinished.on(() => setTimeout(() => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (window.scrollY > max + 2) window.scrollTo(0, Math.max(0, max));
}, 150));
// Erst nach postRenderFinished: dort rollt alphaTab sonst noch sanft zum Strich zurück
api.postRenderFinished.on(() => {
    if (scrollNachRender === null) return;
    const y = scrollNachRender;
    scrollNachRender = null;
    scrollAuf(y);
});

/* Gemerkte Ansicht: alphaTab rollt nach dem Laden von selbst zum Strich (nach dem Zeichnen
   und beim Bereitmelden des Spielers). Bis zur ersten Eingabe oder zum Start rollt es
   deshalb gar nicht, danach wieder wie gewohnt. */
const KEIN_ROLLEN = { forceScrollTo() { }, onBeatCursorUpdating() { }, [Symbol.dispose]() { } };
function rollenFrei() {
    if (api.customScrollHandler === KEIN_ROLLEN) api.customScrollHandler = undefined;
}
['pointerdown', 'keydown'].forEach(t => window.addEventListener(t, rollenFrei, true));
api.playerStateChanged.on(args => { if (args.state === 1) rollenFrei(); });

// Die Noten bekommen ihre Höhe erst kurz nach renderFinished: so lange nachfassen (bis 3 s)
function scrollAuf(y, versuch = 0) {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 2 && versuch < 30) setTimeout(() => scrollAuf(y, versuch + 1), 100);
}

/* --- Stelle mitschreiben (stelleMerken, Abschnitt 2) --- */
window.addEventListener('scroll', () => stelleBald(400), { passive: true });
api.playerPositionChanged.on(() => stelleBald(1000));
api.playerStateChanged.on(args => { if (args.state !== 1) stelleMerken(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) stelleMerken(); });
window.addEventListener('pagehide', stelleMerken);


/* ==============================
   6. EVENT-LISTENER & STARTUP
   ============================== */

// Leertaste → Play/Pause (außer in Textfeldern)
window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
        const activeEl = document.activeElement;
        if (activeEl && ['INPUT', 'TEXTAREA'].includes(activeEl.tagName)) return;
        e.preventDefault();
        handlePlayClick();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && bereich && !e.defaultPrevented) {
        // Pfeiltasten verschieben den Bereich um ein Viertel (außer in Feldern und Reglern)
        const activeEl = document.activeElement;
        if (activeEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || activeEl.getAttribute('role') === 'slider')) return;
        e.preventDefault();
        bereichVerschieben(e.key === 'ArrowLeft' ? -1 : 1);
    } else if (e.key === 'Escape') {
        toggleSheet(false);
        if (document.body.classList.contains('vollbild')) toggleVollbild(false);
    }
});

// Fenstergrößen-Änderung → Padding anpassen
window.addEventListener('resize', adjustContentPadding);

/**
 * Song aus der Adresse uebernehmen, z.B. /trainer/?song=Ruhe (QR-Code, geteilter Link).
 * Passt auf Dateinamen ohne .musicxml oder auf den angezeigten Namen, ohne Gross/Klein.
 * Der Parameter wird danach aus der Adresse entfernt, damit ein Lesezeichen
 * nicht dauerhaft auf diesen Song festgelegt ist.
 */
function applySongFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const wanted = (params.get('song') || '').trim().toLowerCase();
    if (!wanted) return;
    const select = document.getElementById('songSelect');
    const match = Array.from(select.options).find(o =>
        o.value.replace(/\.musicxml$/i, '').toLowerCase() === wanted ||
        o.text.trim().toLowerCase() === wanted);
    if (match) select.value = match.value;
    params.delete('song');
    const rest = params.toString();
    history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
}

/* --- Zugang: freie Lieder (data-frei) für alle, die übrigen nach Chor-Login ---
   status.php sagt, ob das Cookie vom QR-Code bzw. von login.php gilt. Ohne Zugang
   bleiben die übrigen Titel ausgegraut mit Schloss sichtbar, darunter der Login-Eintrag.
   MIT_LOGIN: nur wenn index.html gesperrte Lieder (ohne data-frei) listet, gibt es
   einen Chor-Login. Sind alle frei (öffentliche Fassung, z.B. pankd.de/noten/), entfallen
   Login-Eintrag, Schlösser, Rückmeldung und die Begrüßung. */
const LOGIN_WERT = '__login';
const KANON_LOGIN_WERT = '__kanon';
const MIT_LOGIN = !!document.querySelector('#songSelect option:not([data-frei])');
let hatZugang = false;
let hatKanon = false;    // Kanon-Login (kanon.php, Cookie tvkanon): nur die Kanons

/* Kanons (@dd 20261208): Lieder mit data-kanon. Wer nur zum Kanonsingen kommt (Kanon-Login),
   sieht ausschließlich die Kanons. Chormitglieder sehen sie zusätzlich, wenn sie sie in den
   Einstellungen einschalten (je Gerät gemerkt) oder auch den Kanon-Login haben. Ohne jeden Login
   stehen sie nicht einzeln in der Liste, nur der Eintrag „Kanon-Login“. Mit Chor-Login und ausgeblendeten
   Kanons steht derselbe Eintrag unten und blendet sie direkt ein. */
const KANON_KEY = 'chorTrainerKanons';
const KANON_OPTIONEN = Array.from(document.querySelectorAll('#songSelect option[data-kanon]'));

function kanonsGewuenscht() {
    const v = localStorage.getItem(KANON_KEY);
    return v === null ? hatKanon : v === '1';
}

async function zugangPruefen() {
    if (!MIT_LOGIN) { hatZugang = false; return; }
    try {
        const res = await fetch('status.php', { cache: 'no-store' });
        const st = await res.json();
        hatZugang = !!st.zugang;
        hatKanon = !!st.kanon;
    } catch (e) {
        hatZugang = false;
        hatKanon = false;
    }
}

// Kanons in der Liste mit Chor-Login: ein- oder ausblenden (Zeile in den Einstellungen)
function kanonsUmschalten() {
    const an = !kanonsGewuenscht();
    try { localStorage.setItem(KANON_KEY, an ? '1' : '0'); } catch (e) {}
    kanonListeAnwenden();
    if (!an && document.getElementById('songSelect').selectedOptions[0]?.dataset.kanon !== undefined) {
        document.getElementById('songSelect').selectedIndex = 0;
        loadSelectedSong();
    }
}

function kanonListeAnwenden() {
    const select = document.getElementById('songSelect');
    const zeile = document.getElementById('kanonRow');
    if (zeile) zeile.parentNode.hidden = !hatZugang || !KANON_OPTIONEN.length;
    if (!hatZugang) return;
    const an = kanonsGewuenscht();
    KANON_OPTIONEN.forEach(o => { if (an) select.add(o); else o.remove(); });
    // Kanons ausgeblendet: unten "Kanon-Login", der sie mit Chor-Login sofort zeigt (loadSelectedSong)
    select.querySelector(`option[value="${KANON_LOGIN_WERT}"]`)?.remove();
    if (!an && KANON_OPTIONEN.length) select.add(new Option('🔑 Kanon-Login', KANON_LOGIN_WERT));
    if (!select.selectedOptions[0]) select.selectedIndex = 0;
    const knopf = document.getElementById('kanonBtn');
    if (knopf) knopf.textContent = an ? 'Ausblenden' : 'Zeigen';
    const info = document.getElementById('kanonInfo');
    if (info) info.textContent = an ? 'Stehen unten in der Liedliste.' : 'Zusätzlich in der Liedliste zeigen.';
    listeAnwenden();
}

function zugangAnwenden() {
    document.body.classList.toggle('zugang', hatZugang);
    document.body.classList.toggle('nur-kanon', !hatZugang && hatKanon);
    kanonListeAnwenden();
    if (hatZugang || !MIT_LOGIN) return;
    const select = document.getElementById('songSelect');
    if (hatKanon && KANON_OPTIONEN.length) {
        // Kanon-Login (@dd 20261208): oben die Kanons, darunter die freien Lieder (Bereit), gesperrte verschwinden;
        // unten der Weg zu allen Liedern
        Array.from(select.options).forEach(o => { if (o.dataset.kanon === undefined && o.dataset.frei === undefined) o.remove(); });
        KANON_OPTIONEN.slice().reverse().forEach(o => select.prepend(o));
        select.add(new Option('🔑 Alle Lieder: Chor-Login', LOGIN_WERT));
        listeAnwenden();
        if (!select.selectedOptions[0] || select.value === LOGIN_WERT) select.selectedIndex = 0;
        return;
    }
    // Ohne Login: Kanons nicht einzeln, nur der Login-Eintrag
    KANON_OPTIONEN.forEach(o => o.remove());
    // Freie Lieder nach oben, darunter die gesperrten
    Array.from(select.querySelectorAll('option[data-frei]')).reverse().forEach(o => select.prepend(o));
    Array.from(select.options).forEach(o => {
        if (o.dataset.frei === undefined) {
            o.disabled = true;
            o.text = '🔒 ' + o.text;
        }
    });
    select.add(new Option('🔑 Alle Lieder: Chor-Login', LOGIN_WERT));
    if (KANON_OPTIONEN.length) select.add(new Option('🔑 Kanon-Login', KANON_LOGIN_WERT));
    listeAnwenden();
    // Gespeicherter oder per Link gewählter Song gesperrt: ersten freien nehmen
    if (!select.selectedOptions[0] || select.selectedOptions[0].disabled) {
        select.value = select.querySelector('option[data-frei]').value;
    }
    // Statt "alte Ansicht" (gesperrt) unten den Login anbieten
    // Fußzeile ohne Link (Verein): einen anlegen. Ohne diese Prüfung brach hier alles ab, und Besucher ohne
    // Anmeldung sahen keine Noten (Fehler gefunden 20261108)
    let fuss = document.querySelector('#pageFoot a');
    const fusszeile = document.getElementById('pageFoot');
    if (!fuss && fusszeile) { fuss = document.createElement('a'); fusszeile.appendChild(fuss); }
    if (fuss) {
        fuss.href = 'login.php';
        fuss.textContent = 'Chor-Login: alle Lieder freischalten';
    }
}

/* --- Offline: Service Worker (sw.js) fragt zuerst das Netz, ohne Netz den Speicher ---
   Einmal am Tag und immer, wenn etwas fehlt, alle freigegebenen Lieder abrufen, damit
   sie offline bereitliegen. Die Zeile "Offline" in den Einstellungen zeigt den Stand
   ("5 von 6 Liedern gespeichert") und speichert auf Knopfdruck sofort. */
let offlineLaeuft = false;

function offlineMoeglich() {
    return 'serviceWorker' in navigator && 'caches' in window;
}

// Was der Trainer selbst braucht (wie GRUNDAUSSTATTUNG in sw.js), Adressen wie im Dokument
function offlineProgrammDateien() {
    return ['./', document.querySelector('link[rel=stylesheet]').getAttribute('href'),
        ...Array.from(document.scripts, s => s.getAttribute('src')).filter(Boolean),
        'sonivox.sf2', 'font/Bravura.woff2', 'font/Bravura.woff',
        // Begleitung (@dd 20261109: auch ohne Netz); ihr Ablauf kommt über die Grundausstattung in sw.js
        'begleitung.html', 'begleitung.js'];
}

// Freigegebene Lieder mit ihren Dateien (gesperrte zählen ohne Login nicht mit).
// Mit Klang „Gesang“ gehören die Gesangsspuren aller Tempo-Stufen dazu (stimmen.json sagt,
// welche es gibt; offline liefert sie der Service Worker aus seinem Speicher).
async function offlineLieder() {
    const mitGesang = document.getElementById('soundSelect').value === 'gesang';
    const lieder = [];
    for (const o of document.getElementById('songSelect').options) {
        if (!o.value.endsWith('.musicxml') || o.disabled || o.hidden) continue;   // hidden = Ordner „weg“
        const dateien = [o.value, o.dataset.mp3, hatZugang && o.dataset.neu].filter(Boolean);
        const ordner = gesangOrdner(o);
        if (mitGesang && ordner) {
            const info = await gesangInfoHolen(ordner);
            if (info) {
                dateien.push(ordner + '/stimmen.json', ordner + '/stand.txt');
                for (const name of Object.keys(info.stimmen || {}))
                    for (const stufe of info.tempi || [100]) dateien.push(gesangDatei(ordner, name, stufe));
            }
        }
        lieder.push(dateien);
    }
    return lieder;
}

// Erst exakt, dann ohne ?v=… (der Service Worker behält nur eine Fassung je Datei)
async function istGespeichert(f) {
    const url = new URL(f, location.href).href;
    return !!((await caches.match(url)) || (await caches.match(url, { ignoreSearch: true })));
}

async function offlineStatus() {
    const programm = (await Promise.all(offlineProgrammDateien().map(istGespeichert))).every(Boolean);
    const lieder = await offlineLieder();
    let da = 0;
    for (const dateien of lieder) {
        if ((await Promise.all(dateien.map(istGespeichert))).every(Boolean)) da++;
    }
    return { programm, da, gesamt: lieder.length, fertig: programm && da === lieder.length };
}

// Zeile in den Einstellungen füllen. fortschritt: Text während des Speicherns;
// hinweis: steht einmal vor dem Stand (z.B. wenn das Speichern abbrach)
async function offlineStatusZeigen(fortschritt, hinweis = '') {
    const zeile = document.getElementById('offlineRow');
    const info = document.getElementById('offlineInfo');
    const knopf = document.getElementById('offlineBtn');
    if (!offlineMoeglich()) {
        info.textContent = 'Dieser Browser kann den Trainer nicht offline speichern.';
        knopf.hidden = true;
        return null;
    }
    zeile.classList.toggle('laeuft', offlineLaeuft);
    if (fortschritt) {
        zeile.classList.remove('fertig');
        info.textContent = fortschritt;
        return null;
    }
    const s = await offlineStatus();
    zeile.classList.toggle('fertig', s.fertig);
    const lieder = s.gesamt === 1 ? '1 Lied' : `alle ${s.gesamt} Lieder`;
    const text = s.fertig
        ? `${lieder[0].toUpperCase() + lieder.slice(1)} gespeichert, Netz kann aus.`
        : `${s.da} von ${s.gesamt} Liedern gespeichert${s.programm ? '' : ', Programm fehlt noch'}.`;
    info.textContent = hinweis + text;
    if (!hatZugang && MIT_LOGIN) {
        const mehr = document.createElement('span');
        mehr.className = 'offline-mehr';
        mehr.textContent = 'Weitere Lieder nach dem Chor-Login.';
        info.append(mehr);
    }
    knopf.textContent = s.fertig ? 'Auffrischen' : 'Jetzt speichern';
    return s;
}

// Alle Dateien einmal abrufen; der Service Worker legt jede Antwort in seinen Speicher
async function offlineSpeichern() {
    if (offlineLaeuft) return;
    offlineLaeuft = true;
    try {
        const sw = navigator.serviceWorker;
        await sw.ready;
        // Erst wenn der Service Worker die Seite steuert, landen die Abrufe in seinem Speicher
        if (!sw.controller) {
            await Promise.race([
                new Promise(r => sw.addEventListener('controllerchange', r, { once: true })),
                new Promise(r => setTimeout(r, 5000))
            ]);
        }
        const dateien = [...offlineProgrammDateien(), ...(await offlineLieder()).flat()];
        for (let i = 0; i < dateien.length; i++) {
            offlineStatusZeigen(`Speichere ${i + 1} von ${dateien.length} …`);
            const res = await fetch(dateien[i], { cache: 'no-cache' });
            if (!res.ok) throw new Error(dateien[i] + ': ' + res.status);
            await res.arrayBuffer();   // ganz laden, sonst ist die Antwort noch nicht gespeichert
        }
        try { localStorage.setItem('trainerVorgeladen', new Date().toISOString().slice(0, 10)); } catch (e) { }
    } finally {
        offlineLaeuft = false;
    }
    // Der Service Worker schreibt kurz nach der Antwort in den Speicher: kurz auf ihn warten
    for (let i = 0; i < 8 && !(await offlineStatus()).fertig; i++) {
        await new Promise(r => setTimeout(r, 400));
    }
}

// Knopf "Jetzt speichern" / "Auffrischen" (die ganze Zeile)
async function offlineJetztSpeichern() {
    if (offlineLaeuft || !offlineMoeglich()) return;
    let hinweis = '';
    try { await offlineSpeichern(); }
    catch (e) { console.warn('Offline speichern:', e); hinweis = 'Abgebrochen, kein Netz? '; }
    offlineStatusZeigen(null, hinweis);
}

async function offlineEinrichten() {
    if (!offlineMoeglich()) { offlineStatusZeigen(); return; }
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service Worker:', e));
    const s = await offlineStatusZeigen();
    // Selbst vorladen: wenn etwas fehlt oder heute noch nicht aufgefrischt wurde
    let heute = false;
    try { heute = localStorage.getItem('trainerVorgeladen') === new Date().toISOString().slice(0, 10); } catch (e) { }
    if (!navigator.onLine || (s.fertig && heute)) return;
    try { await offlineSpeichern(); } catch (e) { console.warn('Offline vorladen:', e); }
    offlineStatusZeigen();
}

/* --- Hilfe (?) in einfachem Deutsch ---
   Tipp-Modus: "?" schaltet ihn ein. Alle erklärten Knöpfe bekommen einen gestrichelten
   Rahmen, eine Karte in der größten freien Lücke sagt "auf einen Knopf tippen". Ein Tipp
   löst den Knopf nicht aus, sondern zeigt in der Karte, was er macht. Eine durchsichtige
   Fangfläche über allem nimmt die Tipps an, so reagiert kein Knopf, kein Regler und
   kein Auswahlfeld. "Alles auf einen Blick" öffnet die So-geht's-Seite (alle Knöpfe
   mit Bild, nach Gruppen). "Fertig" oder Esc beendet die Hilfe.
   HILFE: [Gruppe auf der Seite ('' = nur im Tipp-Modus), Wahl (CSS), Knopfbild, Text].
   Im Knopfbild steht {svg:Wahl} für das echte Symbol aus dem Knopf. */
const HILFE = [
    ['Lied hören', '.songwrap', '<span class="k">Lied ⌄</span>',
        'Lied auswählen: antippen und das Lied aus der Liste wählen. Mit dem Griff links verschiebst du ein Lied in der Liste, „weg“ legt es in den Ordner „weg“ unten (nur auf diesem Gerät, „zurück“ holt es wieder).' + (MIT_LOGIN ? ' Lieder mit Schloss gibt es nach dem Chor-Login.' : '')],
    ['Lied hören', '#playBtn, #sheetPlay, .fs-float .play', '<span class="k rund hell">{svg:#playBtn .i-play}</span>',
        'Abspielen und Anhalten. Am Rechner geht das auch mit der Leertaste.'],
    ['Lied hören', '.neu-marke', '<span class="k"><span class="neu-marke-bild">neu</span></span>',
        'Neue Fassung: An dieser Stelle gibt es geänderte Töne. „neu“ antippen schaltet zwischen alter und neuer Fassung um, in den Noten und beim Abspielen. Bei der neuen Fassung ist „neu“ gelb und die geänderten Takte sind gelb hinterlegt.'],
    ['Lied hören', '#voiceControls', '<span class="k rot">Alle</span><span class="k">S</span><span class="k">A</span><span class="k">T</span><span class="k">B</span>',
        'Stimmen: die eigene Stimme antippen (S = Sopran, A = Alt, T = Tenor, B = Bass). Sie klingt dann laut, die anderen leiser. „Alle“ spielt wieder alle gleich laut.'],
    ['Lied hören', '#hpBtn', '<span class="k">{svg:#hpBtn} Aufnahme</span>',
        'Aufnahme anhören: spielt eine echte Aufnahme des Liedes. Noch einmal tippen schließt sie. Gibt es nicht bei jedem Lied.'],
    ['Lied hören', '#hpDl', '<span class="k">{svg:#hpDl} MP3</span>',
        'MP3: speichert die Aufnahme auf dem Gerät, zum Anhören auch ohne Trainer.'],
    ['Üben', '#tonBox', '<span class="k">‹ Tonhöhe 0 ›</span>',
        'Tonhöhe: ‹ klingt einen Halbton tiefer, › einen höher, bis 6 Halbtöne. Klavier und Gesang gehen mit, die Noten bleiben, wie sie geschrieben sind. Gilt für alle Lieder, bis man es zurückstellt; rot heißt verstellt. Zweimal schnell auf die Zahl tippen: wieder 0.'],
    ['Üben', '#tempoBox', '<span class="k">‹ 100 % ›</span>',
        'Tempo: ‹ macht langsamer, › schneller. 100 % ist das Originaltempo, darunter steht es in Schlägen pro Minute (BPM). Zweimal schnell auf die Zahl tippen: Tempo in BPM direkt eintippen.'],
    ['Üben', '#bereichLoopBtn', '<span class="k">{svg:#bereichLoopBtn}</span>',
        'Loop: an (rot) fängt das Lied am Ende wieder von vorn an, wie der Schalter Loop in den Einstellungen.\n' +
        'Mit Bereich: an springt es am Ende des Bereichs zurück an seinen Anfang, aus spielt es weiter. Die roten Wiederholungszeichen in den Noten schalten ebenso.\n' +
        'Bereich ändern: am roten Wiederholungszeichen ziehen macht ihn länger oder kürzer, innen ziehen oder die Pfeiltasten verschieben ihn, in Vierteln (so passt auch ein Auftakt hinein).\n' +
        'Neuer Bereich: außerhalb des Rahmens ziehen.'],
    ['Lied hören', '#chorRegler', '<span class="k">{svg:#chorRegler}</span>',
        'Andere Stimmen: wie laut die übrigen Stimmen neben der eigenen (rot) klingen. Antippen schaltet sie stumm und wieder zurück. Nach rechts oder oben ziehen macht sie lauter, nach links oder unten leiser. Ganz klein (Punkte) sind sie stumm, gleich groß klingen alle gleich laut. Bei „Alle“ blass. Beim Kanon ist ① die eigene Stimme, die anderen Einsätze sind die Mitsänger (eigener Wert je Kanon, anfangs alle gleich laut).'],
    ['Üben', '#metronomeBtn', '<span class="k">{svg:#metronomeBtn}</span>',
        'Metronom: tickt im Takt mit, das Pendel im Knopf schwingt dazu (ausgeschaltet steht es). Antippen schaltet es ein und aus. Wischen wie beim Tempo: nach rechts oder oben lauter, nach links oder unten leiser, von 50 bis 100 %. Dabei steht die Zahl in einer Blase und es ist zu hören, steht das Lied, klickt es zur Probe.'],
    ['Üben', '#alphaTab', '<span class="k hell">♩ ♪</span>',
        'Takt wählen: antippen, er bekommt einen roten Rahmen. Steht das Lied, geht es dort los; läuft es, springt es am nächsten Taktstrich dorthin.\n' +
        'Mehrere Takte: mit der Maus vom ersten zum letzten ziehen, oder den ersten antippen und mit Shift den letzten. Am Handy lange auf den ersten drücken, bis der Rahmen gestrichelt ist, dann ziehen. Im Anfangstakt loslassen bricht ab.\n' +
        'Aufheben: neben die Noten tippen.\n' +
        'Zweimal tippen: auf einen Takt spielt ab seinem Anfang, auf eine Note ab dieser Note, mit Einzählen, wenn es eingestellt ist.\n' +
        'Note antippen: sie erklingt, sonst ändert sich nichts.'],
    ['Ansicht', '#fsBtn', '<span class="k hell">{svg:#fsBtn} Vollbild</span>',
        'Vollbild: nur noch die Noten, groß und ohne Knöpfe. Zurück geht es mit dem kleinen Knopf unten rechts.'],
    ['', '.fs-exit', '', 'Vollbild verlassen: die Knöpfe kommen wieder.'],
    ['Ansicht', '#setBtn', '<span class="k rund">{svg:#setBtn}</span>',
        'Einstellungen: Notengröße, Schriftgröße, Lautstärke der anderen Stimmen, Klang und Offline.'],
    ['', '#playerGrab', '', 'Griff: nach oben ziehen oder antippen öffnet die Einstellungen.'],
    ['Ansicht', '.hilfe-btn', '<span class="k rund">?</span>',
        'Hilfe: einmal tippen schaltet sie ein, dann auf einen Knopf tippen: es erscheint, was er macht. Noch einmal auf „?“ tippen schaltet sie wieder aus.'],
    ['', '#sheetClose', '', 'Schließt die Einstellungen. Nach unten ziehen geht auch.'],
    ['Einstellungen (Zahnrad)', '#zoomBox', '<span class="k hell">‹ 80% ›</span>',
        'Noten: macht die Noten größer oder kleiner. ‹ und › antippen oder darauf wischen.'],
    ['Einstellungen (Zahnrad)', '#textBox', '<span class="k hell">‹ 16 ›</span>',
        'Liedtext: macht den Text unter den Noten größer oder kleiner.'],
    ['Einstellungen (Zahnrad)', '#volBox', '<span class="k hell">‹ 10 % ›</span>',
        'Andere Stimmen: wie laut die übrigen Stimmen neben der eigenen klingen. Ganz links sind sie stumm. Wirkt, sobald eine Stimme gewählt ist.'],
    ['Lied hören', '#nurBtn', '<span class="k">{svg:#nurBtn}</span>',
        'Nur gewählte zeigen: blendet die Noten der anderen Stimmen aus, dann steht nur die eigene Stimme da. Noch einmal tippen zeigt wieder alle. Bei „Alle“ ausgegraut, weil dann keine Stimme gewählt ist.'],
    ['Einstellungen (Zahnrad)', '#soloBtn', '<span class="k hell">an <i class="k-sw"></i></span>',
        'Nur gewählte zeigen: blendet die Noten der anderen Stimmen aus. Dann steht nur die eigene Stimme da.'],
    ['Einstellungen (Zahnrad)', '#loopRow', '<span class="k hell">Loop <i class="k-sw aus"></i></span>',
        'Loop: am Ende fängt das Lied von selbst wieder von vorn an. Derselbe Schalter ist der Loop-Knopf neben Play, solange kein Bereich markiert ist.'],
    ['Einstellungen (Zahnrad)', '#countInRow', '<span class="k hell">Aus</span><span class="k">1 Takt</span><span class="k hell">2 × ¼</span>',
        'Einzählen: vor dem Start klickt es, dann setzen alle gemeinsam ein. „1 Takt“ zählt einen ganzen Takt ein, „2 × ¼“ nur zwei Viertel, „Aus“ startet sofort. Beginnt der Takt mit Pausen, wird auf den ersten Einsatz hin gezählt. Beim Einzählen steht der Strich still, eine Zahl zählt mit (z.B. 3, 4, ►). Gilt für Abspielen und für das zweimalige Tippen auf einen Takt oder eine Note.'],
    ['Einstellungen (Zahnrad)', '#soundChips', '<span class="k">Gesang</span><span class="k hell">Duu</span>',
        'Klang: womit die Noten gespielt werden. „Gesang“ singt mit Text (künstliche Stimmen, noch nicht bei jedem Lied), „Duu“ summt die Töne, dazu Chor, Orgel und andere.'],
    ['Einstellungen (Zahnrad)', '#offlineRow', '<span class="k hell">Offline</span>',
        'Offline: speichert alle Lieder auf dem Gerät. Steht dort „Netz kann aus“, läuft der Trainer auch ohne Internet.'],
    ['Einstellungen (Zahnrad)', '#homescreenRow', '<span class="k hell">Auf den Startbildschirm</span>',
        'Auf den Startbildschirm (iPhone: Home-Bildschirm, Rechner: Lesezeichen): zeigt, wie man den Trainer dort ablegt. Dann ist er mit einem Tipp da, wie eine App, und man muss ihn nicht mehr suchen.'],
    ['Einstellungen (Zahnrad)', '#feedbackRow', '<span class="k hell">Rückmelden</span>',
        'Rückmelden: Wünsche oder Fehler an den Trainer-Betreuer schicken, mit einem Foto der jetzigen Notenansicht. Im Bild rot markieren, was gemeint ist, Persönliches schwärzen. Name freiwillig. Nur mit Chor-Login.']
];
HILFE.push(['Kopfzeile', '.strophewrap', '<span class="k">Alle Strophen</span><span class="k hell">Strophe 2</span>',
    'Strophe: bei Liedern mit mehreren Strophen spielt „Strophe 2“ nur diesen Durchgang, von der Strophe bis zum Ende ihres Refrains (die letzte bis zum Schluss). Mit Loop wird nur sie wiederholt. Ein markierter Bereich gilt vor der Strophe. „Alle Strophen“ spielt das ganze Lied.']);
HILFE.push(['Einstellungen (Zahnrad)', '#kanonRow', '<span class="k hell">Kanons</span>',
    'Kanons: zeigt die Kanons zusätzlich unten in der Liedliste oder blendet sie wieder aus. Nur mit Chor-Login; wer sich als Kanon-Gast anmeldet, sieht ohnehin nur die Kanons.']);
// Admin-Regler für den Pegel je Stimme (nur Hörseite am Mac, ?admin): siehe pegelAdmin()
HILFE.push(['Admin', '#pegelAdmin', '<span class="k">Pegel</span>',
    'Pegel je Stimme (nur für den Admin): gleicht die Lautstärke des Gesangs für dieses Lied ab, in Dezibel. „Speichern“ legt die Werte in pegel.json beim Trainer ab und klappt die Regler wieder zu, beim Ausliefern gelten sie überall. „Pegel ✕“ oder Esc klappt sie ohne Speichern zu.']);
const HILFE_START = 'Auf einen Knopf tippen: hier steht dann, was er macht. Der Knopf selbst wird dabei nicht ausgelöst. Noch einmal „?“ tippen beendet die Hilfe.';

function hilfeSichtbar(e) {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
}

// Alle sichtbaren erklärten Stellen: [Element, Eintrag]
// Nur Stellen, die zu sehen und nicht verdeckt sind (z.B. vom Einstellungsblatt):
// zuoberst in ihrer Mitte liegt sie selbst oder etwas aus ihr. Der Notenbereich zählt immer.
function hilfeStellen() {
    const modus = document.getElementById('hilfeModus');
    const oben = e => {
        const r = e.getBoundingClientRect();
        const x = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).find(t => !modus || !modus.contains(t));
        return x && (x === e || e.contains(x));
    };
    const liste = [];
    for (const eintrag of HILFE) {
        document.querySelectorAll(eintrag[1]).forEach(e => {
            if (hilfeSichtbar(e) && (e.id === 'alphaTab' || oben(e))) liste.push([e, eintrag]);
        });
    }
    return liste;
}

function hilfeZeigen() {
    if (document.getElementById('hilfeModus')) { hilfeEnde(); return; }
    hilfeGewaehlt = null;
    const modus = document.createElement('div');
    modus.id = 'hilfeModus';
    modus.innerHTML = '<div class="hm-fang"></div><svg class="hm-rahmen"></svg>' +
        '<div class="hm-karte" role="dialog" aria-live="polite"><div class="hm-text"></div>' +
        '<div class="hm-knoepfe"><button class="hm-alles" type="button">Alles auf einen Blick</button>' +
        '<button class="hm-fertig" type="button">Fertig</button></div></div>';
    document.documentElement.appendChild(modus);
    document.body.classList.add('hilfe-an');
    modus.querySelector('.hm-text').textContent = HILFE_START;
    modus.querySelector('.hm-fertig').onclick = hilfeEnde;
    modus.querySelector('.hm-alles').onclick = soGehtsZeigen;
    modus.querySelector('.hm-fang').addEventListener('click', e => hilfeTipp(e.clientX, e.clientY));
    hilfeZeichnen();
    window.addEventListener('scroll', hilfeZeichnen, true);
    window.addEventListener('resize', hilfeZeichnen);
}

function hilfeEnde() {
    document.body.classList.remove('hilfe-an');
    const m = document.getElementById('hilfeModus');
    if (m) m.remove();
    const s = document.getElementById('sogehts');
    if (s) s.remove();
    window.removeEventListener('scroll', hilfeZeichnen, true);
    window.removeEventListener('resize', hilfeZeichnen);
}

let hilfeGewaehlt = null;   // zuletzt angetipptes Element (fester Rahmen)

// Rahmen um alle erklärten Stellen, die Karte in die größte freie Lücke
function hilfeZeichnen() {
    const modus = document.getElementById('hilfeModus');
    if (!modus) return;
    const W = innerWidth, H = innerHeight;
    const stellen = hilfeStellen();
    let svg = '';
    // Notenbereich: erklärbar, aber ohne Rahmen (der ginge um die ganze Seite)
    for (const [e] of stellen.filter(([e]) => e.id !== 'alphaTab')) {
        const r = e.getBoundingClientRect();
        const x0 = Math.max(2, r.left - 3), x1 = Math.min(W - 2, r.right + 3);
        const fest = e === hilfeGewaehlt;
        svg += `<rect x="${x0}" y="${r.top - 3}" width="${x1 - x0}" height="${r.height + 6}" rx="10" ` +
            (fest ? 'class="fest"' : '') + '/>';
    }
    const rahmen = modus.querySelector('.hm-rahmen');
    rahmen.setAttribute('viewBox', `0 0 ${W} ${H}`);
    rahmen.setAttribute('width', W);
    rahmen.setAttribute('height', H);
    rahmen.innerHTML = svg;

    // Karte: bei offenem Einstellungsfeld rechts (Rechner) links daneben, sonst über die Breite
    const karte = modus.querySelector('.hm-karte');
    const blatt = document.body.classList.contains('sheet-open') ? document.getElementById('sheet').getBoundingClientRect() : null;
    let links = 12, rechts = W - 12;
    if (blatt && blatt.left > 320) rechts = blatt.left - 12;
    const breite = Math.min(520, rechts - links);
    links = links + (rechts - links - breite) / 2;
    karte.style.left = links + 'px';
    karte.style.width = breite + 'px';
    // Hindernisse: erklärte Stellen (ohne Notenbereich) und das Einstellungsblatt im Band der Karte
    const spannen = stellen.map(([e]) => e).filter(e => e.id !== 'alphaTab')
        .map(e => e.getBoundingClientRect()).concat(blatt ? [blatt] : [])
        .filter(r => r.right > links && r.left < links + breite)
        .map(r => [Math.max(0, r.top - 4), Math.min(H, r.bottom + 4)]).sort((a, b) => a[0] - b[0]);
    let luecke = [0, 0], bis = 0;
    for (const [von, ende] of [...spannen, [H, H]]) {
        if (von - bis > luecke[1] - luecke[0]) luecke = [bis, von];
        bis = Math.max(bis, ende);
    }
    const hoehe = luecke[1] - luecke[0];
    karte.style.maxHeight = Math.max(150, hoehe - 20) + 'px';
    // In der Lücke mittig, notfalls (zu klein) oben unter dem Rand
    const kh = Math.min(karte.offsetHeight, Math.max(150, hoehe - 20));
    karte.style.top = (hoehe >= 170 ? luecke[0] + Math.max(10, (hoehe - kh) / 2) : 10) + 'px';
}

// Hilfetext einsetzen (als Text, nicht als HTML). Längere Texte bestehen aus Abschnitten,
// getrennt durch \n; beginnt ein Abschnitt mit „Titel: “, steht der Titel fett darüber.
function hilfeTextSetzen(ziel, text) {
    ziel.replaceChildren();
    const abschnitte = text.split('\n');
    for (const a of abschnitte) {
        const p = document.createElement('p');
        const m = abschnitte.length > 1 && a.match(/^([^.:]{1,40}): (.*)$/s);
        if (m) {
            const t = document.createElement('strong');
            t.textContent = m[1];
            p.append(t, m[2][0].toUpperCase() + m[2].slice(1));
        } else p.textContent = a;
        ziel.append(p);
    }
}

// Tipp im Hilfe-Modus: Element unter dem Finger suchen (die Fangfläche liegt darüber)
function hilfeTipp(x, y) {
    const modus = document.getElementById('hilfeModus');
    const unter = document.elementsFromPoint(x, y).filter(e => !modus.contains(e));
    let treffer = null;
    for (const e of unter) {
        const eintrag = HILFE.find(h => e.closest(h[1]));
        if (eintrag) { treffer = [e.closest(eintrag[1]), eintrag]; break; }
    }
    // „?“ ist ein Schalter: noch einmal antippen beendet die Hilfe
    if (treffer && treffer[0].matches('.hilfe-btn')) { hilfeEnde(); return; }
    const text = modus.querySelector('.hm-text');
    if (treffer) {
        hilfeGewaehlt = treffer[0];
        hilfeTextSetzen(text, treffer[1][3]);
    } else {
        hilfeGewaehlt = null;
        text.textContent = 'Hier ist kein Knopf. ' + HILFE_START;
    }
    hilfeZeichnen();
}

// So-geht's-Seite: alle Knöpfe mit Bild, nach Gruppen
function soGehtsZeigen() {
    if (document.getElementById('sogehts')) return;
    const seite = document.createElement('div');
    seite.id = 'sogehts';
    seite.setAttribute('role', 'dialog');
    const bild = html => html.replace(/\{svg:([^}]+)\}/g, (_, wahl) => {
        const s = document.querySelector(wahl.includes('svg') || wahl.includes('.i-') ? wahl : wahl + ' svg');
        return s ? s.outerHTML : '';
    });
    let inhalt = '<div class="sg-kopf"><h2>So geht\'s</h2><button class="hm-fertig" type="button">Fertig</button></div><div class="sg-inhalt">';
    let gruppe = null;
    // Ohne Chor-Login keine Einträge zu Funktionen, die es dann nicht gibt
    const zeigen = h => h[0] && (hatZugang || !document.querySelector(h[1])?.closest('.nur-zugang'));
    for (const [g, , b, text] of HILFE.filter(zeigen)) {
        if (g !== gruppe) { inhalt += (gruppe ? '</div>' : '') + `<h3>${g}</h3><div class="sg-gruppe">`; gruppe = g; }
        inhalt += `<div class="sg-zeile"><div class="sg-bild">${bild(b)}</div><div class="sg-text"></div></div>`;
    }
    inhalt += '</div><p class="sg-fuss">Tipp: „?“ antippen und dann auf einen Knopf tippen, dann steht seine Erklärung direkt da.</p></div>';
    seite.innerHTML = inhalt;
    // Texte als Text einsetzen (nicht als HTML)
    const texte = HILFE.filter(zeigen).map(h => h[3]);
    seite.querySelectorAll('.sg-text').forEach((t, i) => hilfeTextSetzen(t, texte[i]));
    seite.querySelector('.hm-fertig').onclick = hilfeEnde;
    document.documentElement.appendChild(seite);
}

document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (document.getElementById('rmVorab')) { rmVorabEnde(); return; }
    if (document.getElementById('rueckmeldung')) { rueckmeldungEnde(); return; }
    const s = document.getElementById('sogehts');
    if (s) s.remove(); else hilfeEnde();
});

/* --- Rückmeldung: Nachricht + Bildschirmfoto per Mail (feedback.php) ---
   Nur mit Chor-Login. Ablauf: Einstellungen und Hilfe zu, kurz warten, dann das
   sichtbare Bild mit html-to-image (lokal, wird erst hier geladen) abfotografieren.
   Im Editor markiert man mit dem Finger rot („das hier“) oder zieht Rechtecke über
   Persönliches, die schwarz übermalt werden, bevor das Bild das Gerät verlässt.
   Name ist freiwillig. */
const RM_BIBLIOTHEK = 'html-to-image_1_11_11.js';
let rmBild = null;        // Bildschirmfoto (HTMLImageElement)
let rmAktionen = [];      // Schritte in Bildpunkten: {art:'schwarz', r:[x,y,b,h]} oder {art:'stift', p:[[x,y],…]}
let rmWerkzeug = 'stift'; // 'stift' = rot markieren, 'schwarz' = Rechteck schwärzen

function rmBibliothekLaden() {
    if (window.htmlToImage) return Promise.resolve();
    return new Promise((ok, fehler) => {
        const s = document.createElement('script');
        s.src = RM_BIBLIOTHEK;
        s.onload = ok;
        s.onerror = () => fehler(new Error('Bibliothek nicht geladen'));
        document.head.appendChild(s);
    });
}

// Sichtbaren Ausschnitt abfotografieren. Die mitscrollenden Teile (Noten, Fußzeile)
// werden dafür kurz um die Scrollhöhe verschoben, weil Safari einen Versatz des
// Wurzelelements im Bild nicht übernimmt. Noten außerhalb des Bildes bleiben weg (schneller).
async function rmFotografieren() {
    await rmBibliothekLaden();
    const y = scrollY;
    const fluss = Array.from(document.body.children).filter(e =>
        e.tagName !== 'SCRIPT' && !['fixed', 'sticky'].includes(getComputedStyle(e).position));
    fluss.forEach(e => { e.style.transform = `translateY(${-y}px)`; });
    try {
        const url = await htmlToImage.toJpeg(document.body, {
            width: innerWidth, height: innerHeight, quality: 0.8, backgroundColor: '#ffffff',
            pixelRatio: Math.min(2, devicePixelRatio || 1),
            filter: n => {
                if (n instanceof Element && n.id === 'einzaehlZahl') return false;   // Einzähl-Kreis nie ins Foto
                if (!(n instanceof Element) || !n.parentElement || !n.parentElement.classList.contains('at-surface')) return true;
                const r = n.getBoundingClientRect();
                return r.bottom > -y && r.top < innerHeight - y;
            }
        });
        const bild = new Image();
        await new Promise((ok, fehler) => { bild.onload = ok; bild.onerror = fehler; bild.src = url; });
        return bild;
    } finally {
        fluss.forEach(e => { e.style.transform = ''; });
    }
}

// Zwischenfenster: sagt kurz, was kommt. „Zurück“ = zur Notenansicht (Noten einstellen oder
// gehen), „Rückmelden“ = jetzige Ansicht fotografieren und den Editor öffnen. Hängt wie der
// Editor nicht im body, ist also nie im Foto.
async function rueckmeldungStarten() {
    if (!hatZugang || document.getElementById('rueckmeldung') || document.getElementById('rmVorab')) return;
    toggleSheet(false);
    hilfeEnde();
    const karte = document.createElement('div');
    karte.id = 'rmVorab';
    karte.setAttribute('role', 'dialog');
    karte.setAttribute('aria-modal', 'true');
    karte.innerHTML = `<div class="rm-karte">
        <h2>Rückmelden</h2>
        <p>Hilf dir und mir, den Flow zu steigern: Wünsche oder Fehler beschreiben oder zeigen.</p>
        <ol>
            <li>Foto der <b>jetzigen Notenansicht</b></li>
            <li>Rot markieren, was gemeint ist, Persönliches schwärzen</li>
            <li>Ein paar Worte dazu. Schreib gern deinen Namen dazu, sonst weiß ich nicht, von wem es kommt (muss aber nicht).</li>
        </ol>
        <p class="rm-klein">Ansicht passt noch nicht? Zurück, Noten einstellen, dann wieder hier.</p>
        <div class="hm-knoepfe">
            <button type="button" class="rm-vorab-zurueck">Zurück</button>
            <button type="button" class="hm-fertig rm-los">Rückmelden</button>
        </div>
    </div>`;
    document.documentElement.appendChild(karte);
    karte.onclick = e => { if (e.target === karte) rmVorabEnde(); };   // Tipp daneben = zurück
    karte.querySelector('.rm-vorab-zurueck').onclick = rmVorabEnde;
    karte.querySelector('.rm-los').onclick = () => { rmVorabEnde(); rueckmeldungOeffnen(); };
    karte.querySelector('.rm-los').focus();
}

function rmVorabEnde() {
    const k = document.getElementById('rmVorab');
    if (k) k.remove();
}

async function rueckmeldungOeffnen() {
    if (!hatZugang || document.getElementById('rueckmeldung')) return;
    await new Promise(r => setTimeout(r, 350));   // Einstellungsblatt ist sicher weggeglitten
    const seite = document.createElement('div');
    seite.id = 'rueckmeldung';
    seite.setAttribute('role', 'dialog');
    // Kompakt: Werkzeuge, Bild, Text, Name, Knöpfe. Der Zugang ist für alle gleich,
    // ohne Name bleibt die Rückmeldung anonym.
    seite.innerHTML = `<div class="rm-innen">
        <h2>Rückmelden</h2>
        <div class="rm-werkzeuge">
            <button type="button" class="chip active rm-bildhinweis" data-werkzeug="stift">✎ Rot markieren</button>
            <button type="button" class="chip rm-bildhinweis" data-werkzeug="schwarz">■ Schwärzen</button>
            <button type="button" class="chip rm-zurueck rm-bildhinweis" disabled title="Letzten Strich wegnehmen">↶</button>
            <button type="button" class="chip rm-loeschen rm-bildhinweis" disabled title="Alle Striche wegnehmen">✕</button>
            <label class="rm-bildzeile"><input type="checkbox" id="rmMitBild" checked>Bild mitsenden</label>
        </div>
        <div class="rm-bild"><div class="rm-warten">Foto wird gemacht …</div></div>
        <textarea id="rmText" maxlength="3000" aria-label="Nachricht" placeholder="Was wünschst du dir, was klemmt?"></textarea>
        <input type="text" id="rmName" maxlength="100" autocomplete="name" aria-label="Name" placeholder="Dein Name (freiwillig)">
        <!-- Gerät: automatisch ausgefüllt, mit ✕ weg (dann fehlen Gerätekennung und Bildschirmgröße in der Mail) -->
        <div class="rm-geraet"><span class="rm-geraet-text"></span><button type="button" class="rm-geraet-x"></button></div>
        <div class="hm-knoepfe">
            <button type="button" class="rm-abbrechen">Zurück</button>
            <button type="button" class="hm-fertig rm-senden">Senden</button>
        </div>
        <div class="rm-status" aria-live="polite"></div>
    </div>`;
    document.documentElement.appendChild(seite);
    seite.querySelector('.rm-abbrechen').onclick = rueckmeldungEnde;
    rmGeraetMit = true;
    rmGeraetZeigen();
    seite.querySelector('.rm-geraet-x').onclick = () => { rmGeraetMit = !rmGeraetMit; rmGeraetZeigen(); };
    // ↶ nimmt den letzten Strich bzw. das letzte Rechteck weg, ✕ alle
    seite.querySelector('.rm-zurueck').onclick = () => { rmAktionen.pop(); rmZeichnen(); };
    seite.querySelector('.rm-loeschen').onclick = () => { rmAktionen = []; rmZeichnen(); };
    seite.addEventListener('keydown', e => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.target.matches('textarea, input')) {
            e.preventDefault();
            rmAktionen.pop();
            rmZeichnen();
        }
    });
    seite.querySelectorAll('[data-werkzeug]').forEach(k => { k.onclick = () => rmWerkzeugWaehlen(k.dataset.werkzeug); });
    rmWerkzeugWaehlen('stift');
    seite.querySelector('.rm-senden').onclick = rueckmeldungSenden;
    seite.querySelector('#rmMitBild').onchange = e => {
        seite.querySelector('.rm-bild').hidden = !e.target.checked;
        seite.querySelectorAll('.rm-bildhinweis').forEach(h => { h.hidden = !e.target.checked; });
    };
    rmBild = null;
    rmAktionen = [];
    // Foto entsteht unter der Rückmelde-Seite: sie hängt nicht im body und ist daher nicht im Bild
    try {
        rmBild = await rmFotografieren();
        const leinwand = document.createElement('canvas');
        leinwand.width = rmBild.naturalWidth;
        leinwand.height = rmBild.naturalHeight;
        seite.querySelector('.rm-bild').replaceChildren(leinwand);
        rmSchwaerzenEinrichten(leinwand);
        rmZeichnen();
    } catch (e) {
        console.warn('Bildschirmfoto:', e);
        seite.querySelector('.rm-bild').innerHTML = '<div class="rm-warten">Bildschirmfoto ging hier leider nicht. Die Nachricht lässt sich trotzdem senden.</div>';
        seite.querySelector('#rmMitBild').checked = false;
    }
    // Nur mit Maus/Tastatur gleich ins Textfeld: am Handy würde die Tastatur das Bild verdecken
    if (matchMedia('(pointer: fine)').matches) seite.querySelector('#rmText').focus();
}

// Gerät lesbar für die Zeile im Editor: „iPhone · Safari · 320 × 568“. Mitgeschickt wird die
// volle Kennung (hilft bei Fehlern), solange die Zeile nicht weggetippt ist.
let rmGeraetMit = true;
function rmGeraetLesbar() {
    const ua = navigator.userAgent;
    const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const geraet = /iPhone/.test(ua) ? 'iPhone' : ipad ? 'iPad' : /Android/.test(ua) ? 'Android'
        : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome'
        : /Safari/.test(ua) ? 'Safari' : '';
    return [geraet, browser, innerWidth + ' × ' + innerHeight].filter(Boolean).join(' · ');
}
function rmGeraetZeigen() {
    const z = document.querySelector('#rueckmeldung .rm-geraet');
    if (!z) return;
    z.classList.toggle('aus', !rmGeraetMit);
    z.querySelector('.rm-geraet-text').textContent = rmGeraetMit ? rmGeraetLesbar() : 'Ohne Angabe zum Gerät';
    const x = z.querySelector('.rm-geraet-x');
    x.textContent = rmGeraetMit ? '✕' : '↶';
    x.title = rmGeraetMit ? 'Angabe zum Gerät weglassen' : 'Angabe zum Gerät wieder dazu';
    x.setAttribute('aria-label', x.title);
}

function rmWerkzeugWaehlen(w) {
    rmWerkzeug = w;
    document.querySelectorAll('#rueckmeldung [data-werkzeug]').forEach(k => k.classList.toggle('active', k.dataset.werkzeug === w));
}

// Bild neu malen: Foto, dann alle Schritte; vorschau = Schritt, der gerade gezogen wird
function rmZeichnen(vorschau) {
    const leinwand = document.querySelector('#rueckmeldung canvas');
    if (!leinwand || !rmBild) return;
    // Zurück/Alles löschen nur, wenn es etwas wegzunehmen gibt
    document.querySelectorAll('#rueckmeldung .rm-zurueck, #rueckmeldung .rm-loeschen').forEach(k => { k.disabled = !rmAktionen.length; });
    const g = leinwand.getContext('2d');
    g.drawImage(rmBild, 0, 0);
    const strich = Math.max(3, leinwand.width / 130);
    for (const a of vorschau ? [...rmAktionen, vorschau] : rmAktionen) {
        if (a.art === 'schwarz') {
            g.fillStyle = a === vorschau ? 'rgba(0,0,0,0.55)' : '#000';
            g.fillRect(...a.r);
        } else if (a.p.length > 1) {
            g.strokeStyle = '#e53935';
            g.lineWidth = strich;
            g.lineCap = 'round';
            g.lineJoin = 'round';
            g.beginPath();
            g.moveTo(...a.p[0]);
            for (const q of a.p.slice(1)) g.lineTo(...q);
            g.stroke();
        }
    }
}

// Finger oder Maus: Rechteck (Schwärzen) oder Linie (Markieren), in Bildpunkte umgerechnet
function rmSchwaerzenEinrichten(leinwand) {
    let aktuell = null, start = null;
    const punkt = e => {
        const r = leinwand.getBoundingClientRect();
        return [(e.clientX - r.left) * leinwand.width / r.width, (e.clientY - r.top) * leinwand.height / r.height];
    };
    const rechteck = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
    leinwand.addEventListener('pointerdown', e => {
        start = punkt(e);
        aktuell = rmWerkzeug === 'stift' ? { art: 'stift', p: [start] } : { art: 'schwarz', r: [...start, 0, 0] };
        leinwand.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    leinwand.addEventListener('pointermove', e => {
        if (!aktuell) return;
        if (aktuell.art === 'stift') aktuell.p.push(punkt(e));
        else aktuell.r = rechteck(start, punkt(e));
        rmZeichnen(aktuell);
    });
    leinwand.addEventListener('pointerup', () => {
        if (!aktuell) return;
        // Kleiner Tipp ohne Ziehen: kein Schritt
        const gross = aktuell.art === 'stift' ? aktuell.p.length > 2 : aktuell.r[2] > 8 && aktuell.r[3] > 8;
        if (gross) rmAktionen.push(aktuell);
        aktuell = null;
        rmZeichnen();
    });
    leinwand.addEventListener('pointercancel', () => { aktuell = null; rmZeichnen(); });
}

function rueckmeldungEnde() {
    const s = document.getElementById('rueckmeldung');
    if (s) s.remove();
    rmBild = null;
    rmAktionen = [];
}

async function rueckmeldungSenden() {
    const seite = document.getElementById('rueckmeldung');
    const status = seite.querySelector('.rm-status');
    const knopf = seite.querySelector('.rm-senden');
    const text = seite.querySelector('#rmText').value.trim();
    if (!text) {
        status.className = 'rm-status schlecht';
        status.textContent = 'Bitte zuerst eine Nachricht schreiben.';
        seite.querySelector('#rmText').focus();
        return;
    }
    const leinwand = seite.querySelector('canvas');
    const mitBild = seite.querySelector('#rmMitBild').checked && leinwand && rmBild;
    if (mitBild) rmZeichnen();   // ohne Vorschau, nur die festen Schritte
    const meta = document.querySelector('meta[name="trainer-version"]');
    const sel = document.getElementById('songSelect');
    const daten = {
        text,
        name: seite.querySelector('#rmName').value.trim(),
        bild: mitBild ? leinwand.toDataURL('image/jpeg', 0.8) : '',
        lied: sel.selectedOptions[0] ? sel.selectedOptions[0].text : '',
        version: meta ? meta.content : '',
        geraet: rmGeraetMit ? navigator.userAgent : '',
        groesse: rmGeraetMit ? innerWidth + '×' + innerHeight : ''
    };
    knopf.disabled = true;
    status.className = 'rm-status';
    status.textContent = 'Wird gesendet …';
    try {
        const res = await fetch('feedback.php', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(daten)
        });
        const antwort = await res.json().catch(() => ({ ok: false, fehler: 'Antwort unlesbar (' + res.status + ')' }));
        if (!antwort.ok) throw new Error(antwort.fehler || 'Fehler ' + res.status);
        status.className = 'rm-status gut';
        status.textContent = 'Danke! Die Rückmeldung ist angekommen.';
        setTimeout(rueckmeldungEnde, 2200);
    } catch (e) {
        knopf.disabled = false;
        status.className = 'rm-status schlecht';
        status.textContent = (navigator.onLine === false ? 'Kein Internet. ' : '') + 'Nicht gesendet: ' + e.message + '. Der Text bleibt stehen, bitte später noch einmal.';
    }
}

/* --- Versionsnummer aus <meta name="trainer-version"> anzeigen --- */
function versionZeigen() {
    const meta = document.querySelector('meta[name="trainer-version"]');
    const v = meta ? meta.content : '';
    document.querySelectorAll('[data-version]').forEach(e => { e.textContent = v ? 'Version ' + v : ''; });
}

/* --- Homescreen: Begrüßung mit Anleitung, damit man den Trainer wiederfindet ---
   Beim Öffnen im Browser (nicht vom Homescreen aus) erscheint eine kurze Anleitung
   für das erkannte Gerät (iPhone/iPad, Android, Samsung-Browser, Rechner). Beim ersten
   Mal nur „Okay“, ab dem zweiten Mal auch „Nicht mehr anzeigen“. Dieselbe Anleitung
   steht jederzeit in den Einstellungen (Zeile „Homescreen“). */
const HS_KEY = 'chorTrainerHomescreen';

function vomHomescreen() {
    return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

function geraetErkennen() {
    const ua = navigator.userAgent;
    // iPad meldet sich seit iPadOS 13 als Mac, hat aber einen Touchscreen
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ipad';
    if (/iPhone|iPod/.test(ua)) return 'iphone';
    if (/SamsungBrowser/.test(ua)) return 'samsung';
    if (/Android/.test(ua)) return 'android';
    return /Mac/.test(ua) ? 'mac' : 'pc';
}

const HS_TEILEN = '<svg viewBox="0 0 24 24" class="hs-sym"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5M6 11H5v10h14V11h-1"/></svg>';
const HS_TEILEN_ANDROID = '<svg viewBox="0 0 24 24" class="hs-sym"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8 15.8 6.2M8.2 13.2l7.6 4.6"/></svg>';
const HS_ANLEITUNG = {
    iphone: ['Auf den Home-Bildschirm legen', [
        `In Safari unten auf das Teilen-Symbol ${HS_TEILEN} tippen. Bei neuerem iOS erst auf „•••“ unten rechts, dann auf „Teilen“.`,
        '„Zum Home-Bildschirm“ wählen. Falls nicht zu sehen: etwas nach oben wischen.',
        'Oben rechts auf „Hinzufügen“ tippen.']],
    ipad: ['Auf den Home-Bildschirm legen', [
        `In Safari oben rechts auf das Teilen-Symbol ${HS_TEILEN} tippen.`,
        '„Zum Home-Bildschirm“ wählen. Falls nicht zu sehen: etwas nach oben wischen.',
        'Oben rechts auf „Hinzufügen“ tippen.']],
    android: ['Auf den Startbildschirm legen', [
        `Auf „Teilen“ ${HS_TEILEN_ANDROID} tippen (in der Adressleiste oder im Menü).`,
        '„Zum Startbildschirm“ oder „App installieren“ wählen. Falls nicht zu sehen: in der Liste weiterwischen.',
        'Auf „Hinzufügen“ tippen (manchmal zweimal).']],
    samsung: ['Auf den Startbildschirm legen', [
        'Unten rechts auf das Menü <b class="hs-taste">≡</b> tippen.',
        '„Seite hinzufügen zu“ wählen, dann „Startbildschirm“.',
        'Auf „Hinzufügen“ tippen.']],
    mac: ['Als Lesezeichen speichern', [
        'Die Tasten <b class="hs-taste">⌘</b> und <b class="hs-taste">D</b> zusammen drücken, dann „Hinzufügen“.',
        'In Safari geht auch: Menü „Ablage“, dann „Zum Dock hinzufügen“. Dann liegt der Trainer unten im Dock.']],
    pc: ['Als Lesezeichen speichern', [
        'Die Tasten <b class="hs-taste">Strg</b> und <b class="hs-taste">D</b> zusammen drücken.',
        'Auf „Fertig“ oder „Hinzufügen“ klicken.']]
};

/* Chrome, Edge und Samsung-Browser bieten das Hinzufügen selbst an (beforeinstallprompt).
   Das Ereignis wird aufgehoben; die Anleitung zeigt dann oben einen Knopf, der den
   Dialog des Browsers öffnet. Ohne Ereignis (iPhone, Firefox, schon installiert)
   bleibt es bei der Anleitung. */
let hsInstallEreignis = null;
window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    hsInstallEreignis = e;
    const el = document.getElementById('homescreen');
    if (el) hsInstallKnopf(el);
});
window.addEventListener('appinstalled', () => {
    hsInstallEreignis = null;
    const el = document.getElementById('homescreen');
    if (el) el.querySelector('.hs-ok').click();
});

/** Knopf „Jetzt hinzufügen“ in die offene Anleitung setzen, falls der Browser es anbietet. */
function hsInstallKnopf(el) {
    const platz = el.querySelector('.hs-install');
    if (!platz || !hsInstallEreignis || platz.firstChild) return;
    platz.innerHTML = '<button type="button">Jetzt hinzufügen</button>'
        + '<p class="hs-klein">Klappt das nicht, hilft die Anleitung unten.</p>';
    platz.querySelector('button').onclick = async () => {
        const ereignis = hsInstallEreignis;
        if (!ereignis) return;
        hsInstallEreignis = null;   // der Browser erlaubt prompt() nur einmal
        ereignis.prompt();
        const wahl = await ereignis.userChoice.catch(() => null);
        if (wahl && wahl.outcome === 'accepted') el.querySelector('.hs-ok').click();
        else platz.innerHTML = '';
    };
}

function hsStand() {
    try { return JSON.parse(localStorage.getItem(HS_KEY) || '{}'); } catch (e) { return {}; }
}
function hsMerken(stand) {
    try { localStorage.setItem(HS_KEY, JSON.stringify(stand)); } catch (e) { }
}

/** Anleitung zeigen. begruessung = true: Begrüßung beim Öffnen (mit Zähler). */
function homescreenZeigen(begruessung) {
    if (document.getElementById('homescreen')) return;
    if (!begruessung) toggleSheet(false);
    const geraet = geraetErkennen();
    const [, schritte] = HS_ANLEITUNG[geraet];
    const stand = hsStand();
    const mitAus = begruessung && (stand.gezeigt || 0) >= 1;
    const handy = !['mac', 'pc'].includes(geraet);
    const el = document.createElement('div');
    el.id = 'homescreen';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    const apple = geraet === 'iphone' || geraet === 'ipad';
    // Blickfang: so sieht es danach aus (Handy: Home-Bildschirm, Rechner: Lesezeichenleiste)
    const bild = handy
        ? `<div class="hs-bild hs-handy" aria-hidden="true">${'<i></i>'.repeat(5)}<span class="hs-app"><img src="apple-touch-icon.png" alt=""><em>Chor-Trainer</em></span>${'<i></i>'.repeat(2)}</div>`
        : `<div class="hs-bild hs-leiste" aria-hidden="true"><i></i><i></i><span class="hs-lz"><img src="favicon-32.png" alt="">Chor-Trainer</span><i></i></div>`;
    // Begrüßung: Grund, Hinweis auf die Einstellungen und „Okay“ zuerst, die Anleitung
    // darunter. Beim ersten Mal steht „Nicht mehr anzeigen“ ganz unten, danach neben
    // „Okay“. Aus den Einstellungen: Anleitung, „Okay“ am Ende.
    const knopfOk = '<button type="button" class="hs-ok">Okay</button>';
    const knopfAus = '<button type="button" class="hs-aus">Nicht mehr anzeigen</button>';
    const anleitung = `<h3>So geht’s</h3><ol>${schritte.map(t => `<li>${t}</li>`).join('')}</ol>`
        + (handy ? '<p class="hs-klein">Fehlt das Menü (zum Beispiel aus WhatsApp geöffnet)? Dann die Seite zuerst im Browser öffnen.</p>' : '');
    el.innerHTML = `<div class="hs-karte">
        ${bild}
        <h2>${handy
            ? `Chor‑Trainer auf den ${apple ? 'Home-Bildschirm' : 'Startbildschirm'} legen`
            : 'Chor‑Trainer als Lesezeichen speichern'}</h2>
        <p class="hs-wichtig">Damit man ihn mit einem ${handy ? 'Tipp' : 'Klick'} wiederfindet.</p>
        <div class="hs-install"></div>
        ${begruessung
            ? `<p class="hs-klein">Die Anleitung steht auch in den Einstellungen (Zahnrad) unter „${hsZeilenName(geraet)}“.</p>
               <div class="hs-knoepfe">${mitAus ? knopfAus : ''}${knopfOk}</div>
               ${anleitung}
               ${mitAus ? '' : `<div class="hs-knoepfe hs-unten">${knopfAus}</div>`}`
            : `${anleitung}<div class="hs-knoepfe">${knopfOk}</div>`}
        </div>`;
    const zu = () => { el.remove(); document.removeEventListener('keydown', taste, true); };
    const taste = e => { if (e.key === 'Escape') { e.stopPropagation(); zu(); } };
    document.addEventListener('keydown', taste, true);
    el.querySelector('.hs-ok').onclick = zu;
    const aus = el.querySelector('.hs-aus');
    if (aus) aus.onclick = () => { hsMerken({ ...hsStand(), aus: true }); zu(); };
    if (begruessung) hsMerken({ ...stand, gezeigt: (stand.gezeigt || 0) + 1 });
    document.documentElement.appendChild(el);
    hsInstallKnopf(el);
}

/** Name der Einstellungs-Zeile: das Wort, das auch im Menü des Geräts steht. */
function hsZeilenName(geraet) {
    if (geraet === 'iphone' || geraet === 'ipad') return 'Auf den Home-Bildschirm';
    if (geraet === 'mac' || geraet === 'pc') return 'Lesezeichen setzen';
    return 'Auf den Startbildschirm';
}

/** Beim Öffnen begrüßen, außer vom Homescreen aus oder nach „Nicht mehr anzeigen“. */
function homescreenBegruessen() {
    const geraet = geraetErkennen();
    const titel = document.getElementById('homescreenTitel');
    const info = document.getElementById('homescreenInfo');
    if (titel) titel.textContent = hsZeilenName(geraet);
    if (info && (geraet === 'mac' || geraet === 'pc')) info.textContent = 'Chor-Trainer mit einem Klick wiederfinden';
    if (vomHomescreen()) {
        if (info) info.textContent = 'Liegt schon dort ✓';
        return;
    }
    // Ungefragt nur im Chor-Trainer: Mitglieder sollen ihn auf den Startbildschirm legen,
    // die öffentliche Fassung drängt sich Besuchern nicht auf
    if (hsStand().aus || !MIT_LOGIN) return;
    // Lesezeichen-Tipp vorerst aus. Zum Wiederanschalten
    // diese Zeile auf true setzen – homescreenZeigen und das #homescreen-HTML bleiben erhalten.
    const LESEZEICHEN_TIPP_AN = false;
    if (!LESEZEICHEN_TIPP_AN) return;
    setTimeout(() => homescreenZeigen(true), 1200);
}

/* --- Keine Tastatur von selbst ---
   Als Web-App vom Homescreen gestartet wählt iOS teils von selbst ein Eingabefeld
   an (Taktnummer), dann geht die Zahlentastatur auf. In den ersten Sekunden nach dem
   Start wird ein Feld deshalb wieder abgewählt, wenn niemand getippt oder eine Taste
   gedrückt hat. */
(() => {
    let letzteEingabe = -Infinity;
    const merken = () => { letzteEingabe = performance.now(); };
    ['pointerdown', 'touchstart', 'mousedown', 'keydown'].forEach(t => document.addEventListener(t, merken, true));
    const pruefen = e => {
        const feld = e && e.target && e.target.matches ? e.target : document.activeElement;
        if (!feld || !feld.matches('input, textarea, select')) return;
        if (performance.now() - letzteEingabe > 1000) feld.blur();
    };
    document.addEventListener('focusin', pruefen, true);
    // auch beim Zurückkehren in die App (iOS stellt den Fokus wieder her)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(pruefen, 50); });
    window.addEventListener('pageshow', () => setTimeout(pruefen, 50));
    setTimeout(() => document.removeEventListener('focusin', pruefen, true), 8000);
})();

// Rand beim Drehen oder Ändern der Fenstergröße anpassen (nur wenn er sich ändert)
window.addEventListener('resize', () => {
    const rand = notenRand();
    if (String(rand) === String(api.settings.display.padding)) return;
    api.settings.display.padding = rand;
    api.updateSettings();
    api.render();
});

/* --- Startup-Sequenz --- */

// 0. Versionsnummer
versionZeigen();

// 1. Gespeicherte Einstellungen laden
loadSavedSettings();

// 1b. Song aus der Adresse hat Vorrang vor dem zuletzt gewaehlten
applySongFromUrl();

// 1c. Bedienelemente auf die geladenen Werte setzen
buildSoundChips();
updateBgDisplay();
updateBpmDisplay();
document.getElementById('textSizeDisplay').innerText = currentTextSize;
document.getElementById('zoomDisplay').innerText = Math.round(currentScale * 100) + "%";
adjustContentPadding();

// 2. Einstellungen auf die API anwenden
api.playbackSpeed = currentTempoFactor;
api.settings.display.scale = currentScale;
api.metronomeVolume = document.getElementById('metronomeBtn').classList.contains('active') ? metronomLaut : 0;
metroWertZeigen();
loopAnwenden();  // native AlphaTab-Loop aktivieren, Knopf neben Play zeigt den Zustand
countInAnwenden();
applyTextFont();
api.updateSettings();
api.render();

// 3. Zugang klären, dann Song laden und Offline-Speicher einrichten
(async () => {
    await zugangPruefen();
    zugangAnwenden();
    loadSelectedSong();
    offlineEinrichten();
    homescreenBegruessen();
})();


/* --- Admin: Regler für pegel.json (nur mit ?admin und nur, wo der Server /__pegel kennt) --- */
const PEGEL_SICHTBAR_KEY = 'chorTrainerPegelAdminOffen';
let pegelAdminAn = false;

async function pegelAdmin() {
    if (!new URLSearchParams(location.search).has('admin')) return;
    const ok = await fetch('__pegel', { cache: 'no-store' }).then(r => r.ok).catch(() => false);
    if (!ok) return;
    pegelAdminAn = true;
    const box = document.createElement('section');
    box.id = 'pegelAdmin';
    box.innerHTML = '<button type="button" class="pa-schalter" aria-expanded="false">Pegel</button>' +
        '<div class="pa-inhalt" hidden><div class="pa-zeilen"></div>' +
        '<div class="pa-knoepfe"><button type="button" class="pa-null">Alle 0 dB</button>' +
        '<button type="button" class="pa-speichern">Speichern</button></div>' +
        '<div class="pa-stand" aria-live="polite"></div></div>';
    document.body.appendChild(box);
    const schalter = box.querySelector('.pa-schalter');
    const offen = an => {
        box.querySelector('.pa-inhalt').hidden = !an;
        schalter.setAttribute('aria-expanded', an);
        box.classList.toggle('offen', an);
        schalter.textContent = an ? 'Pegel  ✕' : 'Pegel';
        schalter.setAttribute('aria-label', an ? 'Pegel zuklappen' : 'Pegel aufklappen');
        try { localStorage.setItem(PEGEL_SICHTBAR_KEY, an ? '1' : ''); } catch (e) {}
    };
    schalter.onclick = () => offen(box.querySelector('.pa-inhalt').hidden);
    box.querySelector('.pa-null').onclick = () => {
        delete pegelAlle[pegelLied()];
        pegelAdminZeilen();
        updateTrackVolumes();
        pegelStand('Nicht gespeichert');
    };
    box.querySelector('.pa-speichern').onclick = async () => {
        try {
            const r = await fetch('__pegel', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(pegelAlle) });
            pegelStand(r.ok ? 'Gespeichert' : 'Speichern ging nicht (' + r.status + ')');
            // Nach dem Speichern wieder klein: nur der Knopf „Pegel“ bleibt
            if (r.ok) setTimeout(() => { offen(false); schalter.focus(); }, 900);
        } catch (e) { pegelStand('Speichern ging nicht'); }
    };
    window.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !box.querySelector('.pa-inhalt').hidden && !document.getElementById('hilfeModus')) {
            offen(false);
            schalter.focus();
        }
    });
    let gemerkt = '';
    try { gemerkt = localStorage.getItem(PEGEL_SICHTBAR_KEY) || ''; } catch (e) {}
    offen(!!gemerkt);
    pegelGeladen.then(pegelAdminZeilen);
}

function pegelStand(text) {
    const el = document.querySelector('#pegelAdmin .pa-stand');
    if (el) el.textContent = text;
}

/** Je Stimme des geladenen Lieds ein Regler (-12 … +12 dB, halbe Schritte). */
function pegelAdminZeilen() {
    const ziel = document.querySelector('#pegelAdmin .pa-zeilen');
    if (!ziel || !api.score) return;
    const lied = pegelLied();
    const werte = pegelAlle[lied] || {};
    ziel.innerHTML = '';
    api.score.tracks.filter(t => t.name && t.staves.length > 0).forEach(t => {
        const name = spurName(t);
        const zeile = document.createElement('label');
        zeile.className = 'pa-zeile';
        const db = werte[name] || 0;
        zeile.innerHTML = '<span class="pa-name"></span><input type="range" min="-12" max="12" step="0.5">' +
            '<span class="pa-wert"></span>';
        zeile.querySelector('.pa-name').textContent = name;
        const regler = zeile.querySelector('input');
        const wert = zeile.querySelector('.pa-wert');
        const zeigen = v => { wert.textContent = (v > 0 ? '+' : '') + String(v).replace('.', ',') + ' dB'; };
        regler.value = db;
        regler.setAttribute('aria-label', 'Pegel ' + name);
        zeigen(db);
        regler.addEventListener('input', () => {
            const v = parseFloat(regler.value);
            pegelAlle[lied] = Object.assign({}, pegelAlle[lied], { [name]: v });
            if (!v) delete pegelAlle[lied][name];
            if (!Object.keys(pegelAlle[lied]).length) delete pegelAlle[lied];
            zeigen(v);
            updateTrackVolumes();
            pegelStand('Nicht gespeichert');
        });
        ziel.appendChild(zeile);
    });
    pegelStand('');
}

pegelAdmin();


/* --- Strophen: bei Liedern mit mehreren Strophen nur einen Durchgang spielen ---
   Der Durchgang ist ein Ausschnitt der gespielten Abfolge (tickCache mit Wiederholungen
   und Klammern), so bleiben Strich und Gesang synchron. Durchgang n beginnt beim n-ten
   Erklingen des Takts mit dem Wiederholungsanfang und endet beim nächsten, der letzte
   am Liedende (Refrain-Wiederholung, Coda). Ohne Bereich ist er der Abspielbereich, Loop
   wiederholt dann nur ihn. Die Wahl gilt je Lied und wird gemerkt. */
const STROPHE_KEY = 'chorTrainerStrophe';

function strophenGemerkt() {
    try { return JSON.parse(localStorage.getItem(STROPHE_KEY) || '{}') || {}; } catch (e) { return {}; }
}

/* Kanon (@dd 20261208): Die Partitur ist eine Runde der Melodie lang (wie im Druck). Stimmen „Einsatz 1“
   … „Einsatz n“ singen sie reihum versetzt, Einsatz k beginnt im k-ten Abschnitt mit dem Anfang; in der
   Schleife ergibt das den vollen Kanon. Zu sehen ist nur Einsatz 1 (+ Ostinato).
   Bedienung (Grilling @dd 20261208) in der Stimmenleiste:
     ① ② ③ … O   Knopf an = Stimme hörbar (farbig, blitzt bei jedem Ton), aus = still (grau, keine Marke);
                 ① bleibt immer an. Gemerkt je Lied wie sonst die Stimmenwahl (activeTracks).
     „Kanon“     an: ① fängt allein an, die anderen setzen an ihrer Stelle nacheinander ein (Knopf-Tipp geht
                 vor); aus: es singt, was die Knöpfe sagen. Vorgabe an, Loop beim Kanon Vorgabe an.
   Kanon-Schalter und Loop je Lied in KANON_STAND_KEY. */
const KANON_STAND_KEY = 'chorTrainerKanonStand';   // { "<Lied>": { an: bool, loop: bool } }
const KANON_FARBEN = ['#f85454', '#2f7de1', '#1f9d55', '#9b4dd8', '#e08a00', '#0f9aa8', '#c2417a', '#6b7280', '#8a6d3b'];
const OSTINATO_FARBE = '#8a6d3b';
let kanonAn = true;      // Schalter „Kanon“: Einsätze kommen nacheinander herein
let kanonLoop = true;    // Loop beim Kanon (eigener Stand, damit der allgemeine Loop unberührt bleibt)
let normalDb = null;     // „Andere Stimmen“ außerhalb des Kanons, solange ein Kanon geladen ist (sonst null)

function kanonStand() {
    try { return JSON.parse(localStorage.getItem(KANON_STAND_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function kanonStandMerken() {
    const g = kanonStand();
    g[lastLoadedFile] = { an: kanonAn, loop: kanonLoop, db: currentDb };
    try { localStorage.setItem(KANON_STAND_KEY, JSON.stringify(g)); } catch (e) {}
}

function kanonNormalDb() {
    if (normalDb === null) return;
    currentDb = normalDb;
    normalDb = null;
    updateBgDisplay();
}

// Kanon (@dd 20261208): oben auf dem Blatt steht „Kanon“ (Titel oder Untertitel, in MuseScore einfach
// den Untertitel „Kanon“ setzen) und die Stimmen heißen „Einsatz 1“ … „Einsatz n“ (+ „Ostinato“).
// Ergebnis: Zahl der Einsätze, sonst 0. Stimmennamen allein machen kein Lied zum Kanon.
function kanonAngabe() {
    const kopf = gesangPartitur.split('<part-list')[0];
    if (!/(^|[^a-zäöüß])kanon([^a-zäöüß]|$)/i.test(kopf)) return 0;
    const n = (gesangPartitur.match(/<part-name[^>]*>\s*Einsatz[\s\u00a0]+\d+\s*</g) || []).length;
    return n > 1 ? n : 0;
}

function kanonErmitteln() {
    kanonInfo = null;
    if (!api.score || !api.tickCache) return null;
    if (!kanonAngabe()) { kanonNormalDb(); return null; }
    const einsaetze = [], ostinato = [];
    api.score.tracks.forEach((t, i) => {
        const m = spurName(t).match(/^Einsatz (\d)$/);
        if (m) einsaetze.push({ index: i, nr: +m[1] });
        else if (/^Ostinato/i.test(spurName(t))) ostinato.push(i);
    });
    if (einsaetze.length < 2) { kanonNormalDb(); return null; }
    einsaetze.sort((a, b) => a.nr - b.nr);
    const takte = api.tickCache.masterBars;
    const lang = takte.length / einsaetze.length;     // Takte je Abschnitt
    if (!Number.isInteger(lang)) { kanonNormalDb(); return null; }
    einsaetze.forEach((e, k) => { e.ab = takte[k * lang].start; });
    kanonInfo = { einsaetze, ostinato };
    kanonTexteFaerben();
    // Stand dieses Lieds: Schalter und Loop, Knöpfe ohne gemerkte Wahl alle an, ① immer
    const st = kanonStand()[lastLoadedFile] || {};
    kanonAn = st.an !== false;
    kanonLoop = st.loop !== false;
    // „Andere Stimmen“ je Kanon eigen, Vorgabe alle gleich laut; der Wert der übrigen Lieder bleibt gemerkt
    if (normalDb === null) normalDb = currentDb;
    currentDb = st.db !== undefined ? st.db : KANON_DB;
    updateBgDisplay();
    if (!activeTracks.size) [...einsaetze.map(e => e.index), ...ostinato].forEach(i => activeTracks.add(i));
    activeTracks.add(einsaetze[0].index);
    clearTimeout(kanonUhr); kanonUhr = null;
    kanonDrinAb(api.tickPosition, true);
    updateTrackButtons();
    updateTrackVolumes();
    return kanonInfo;
}

// Lautstärke einer Kanon-Spur (0 = still), null = keine Kanon-Spur. ① ist die eigene Stimme (voll),
// die übrigen hörbaren Einsätze und das Ostinato folgen „Andere Stimmen“ (@dd 20261208)
function kanonFaktor(i) {
    if (!kanonInfo) return null;
    const e = kanonInfo.einsaetze.find(x => x.index === i);
    if (!e && !kanonInfo.ostinato.includes(i)) return null;
    if (!activeTracks.has(i)) return 0;
    if (kanonAn && e && !kanonDrin.has(i)) return 0;
    if (e === kanonInfo.einsaetze[0]) return 1;
    if (!e) return bgAmplitude() * OSTINATO_PEGEL;
    return bgAmplitude();
}
// „Andere Stimmen“ im Kanon: Vorgabe −10 dB, etwa 33 % (@dd 20261208); je Kanon gemerkter Wert geht vor
const KANON_DB = -10;
// Ostinato leiser als die Einsätze (@dd 20261208: „das Ostinato leiser“), etwa −4,4 dB
const OSTINATO_PEGEL = 0.6;

// Schalter „Kanon“ (statt „Alle“ in der Stimmenleiste)
function kanonSchalter() {
    kanonAn = !kanonAn;
    kanonStandMerken();
    clearTimeout(kanonUhr); kanonUhr = null;
    kanonDrinAb(api.tickPosition, true);
    updateTrackButtons();
    updateTrackVolumes();
    kanonMarken();
}

// Wer bis zu dieser Stelle eingesetzt hat (neu ab der Stelle, sonst nur dazu)
function kanonDrinAb(tick, neu) {
    if (!kanonInfo) return;
    if (neu) kanonDrin = new Set();
    kanonInfo.einsaetze.forEach(e => { if (e.ab <= tick) kanonDrin.add(e.index); });
}

// Beim Abspielen: Einsätze genau zur Taktgrenze hörbar machen (kurz vorher geplant)
api.playerPositionChanged.on(e => {
    if (!kanonInfo || !kanonAn || api.playerState !== 1) return;
    const naechster = kanonInfo.einsaetze.find(x => !kanonDrin.has(x.index));
    if (!naechster) return;
    const msJeTick = viertelMs() / 960;
    const bis = (naechster.ab - e.currentTick) * msJeTick;
    if (bis > 400 || kanonUhr) return;
    kanonUhr = setTimeout(() => {
        kanonUhr = null;
        if (!kanonAn || !kanonInfo) return;
        kanonDrin.add(naechster.index);
        updateTrackVolumes();
        kanonMarken();
        // Einsetzen zeigen: Hinweis an der Stelle von ① und der Knopf blitzen (nur wenn die Stimme an ist)
        if (activeTracks.has(naechster.index)) kanonEinsatzZeigen(naechster);
    }, Math.max(0, bis - 15));
});
// Start von vorn (vor dem zweiten Einsatz): wieder nur ①, die anderen kommen nacheinander herein
api.playerStateChanged.on(args => {
    if (!kanonInfo || !kanonAn) return;
    if (args.state === 1 && api.tickPosition < kanonInfo.einsaetze[1].ab) {
        clearTimeout(kanonUhr); kanonUhr = null;
        kanonDrinAb(api.tickPosition, true);
        updateTrackVolumes();
        kanonMarken();
    }
});

// Rahmen der Notenfläche im #alphaTab-Kasten (für Marken und Hinweise)
function kanonFlaeche() {
    const box = document.getElementById('alphaTab');
    const lookup = api.renderer && api.renderer.boundsLookup;
    const flaeche = box && box.querySelector('.at-surface');
    if (!box || !lookup || !flaeche || !api.tickCache) return null;
    const ab = box.getBoundingClientRect(), fb = flaeche.getBoundingClientRect();
    return { box, lookup, dx: fb.left - ab.left, dy: fb.top - ab.top };
}

// Schlag in der sichtbaren Melodie (Einsatz 1) an der Stelle, an der Einsatz e beim Tick gerade ist
function kanonSchlagBounds(f, e, tick) {
    const takte = api.tickCache.masterBars;
    const gesamt = takte[takte.length - 1].end;
    const t = ((tick - e.ab) % gesamt + gesamt) % gesamt;
    const fund = api.tickCache.findBeat(new Set([kanonInfo.einsaetze[0].index]), t);
    return fund && fund.beat ? f.lookup.findBeat(fund.beat) : null;
}

/* Marken: Jeder andere hörbare Einsatz zeigt als farbiger Strich mit Nummer über den Noten, wo er gerade
   singt (Stelle um seinen Einsatz versetzt, reihum). */
let kanonMarkenTick = -1;
function kanonMarken(tick = api.tickPosition) {
    const box = document.getElementById('alphaTab');
    const alte = box ? box.querySelectorAll('.kanon-marke') : [];
    const f = kanonInfo && kanonFlaeche();
    if (!f) { alte.forEach(e => e.remove()); return; }
    const da = new Map(Array.from(alte, e => [e.dataset.nr, e]));
    kanonInfo.einsaetze.forEach((e, k) => {
        // ① zeigt seine Stelle immer (kräftiger als der Cursor), die anderen nur, wenn sie zu hören sind
        if (k > 0 && !(activeTracks.has(e.index) && (!kanonAn || kanonDrin.has(e.index)))) return;
        const bb = kanonSchlagBounds(f, e, tick);
        if (!bb) return;
        const v = bb.visualBounds, takt = bb.barBounds.visualBounds;
        let m = da.get(String(e.nr));
        if (m) da.delete(String(e.nr));
        else {
            m = document.createElement('div');
            m.className = 'kanon-marke' + (k === 0 ? ' eins' : '');
            m.dataset.nr = e.nr;
            m.style.setProperty('--farbe', KANON_FARBEN[(e.nr - 1) % KANON_FARBEN.length]);
            m.innerHTML = `<b>${e.nr}</b>`;
            f.box.appendChild(m);
        }
        m.style.left = (f.dx + v.x + v.w / 2) + 'px';
        m.style.top = (f.dy + takt.y) + 'px';
        m.style.height = takt.h + 'px';
    });
    da.forEach(e => e.remove());
}

// Einsetzen: „② setzt ein“ blitzt an der Stelle von ① auf (dort steht es auch in den Noten)
function kanonEinsatzZeigen(e) {
    knopfBlitz(e.index);
    const f = kanonFlaeche();
    if (!f) return;
    const bb = kanonSchlagBounds(f, kanonInfo.einsaetze[0], api.tickPosition);
    if (!bb) return;
    const h = document.createElement('div');
    h.className = 'kanon-einsatz';
    h.style.setProperty('--farbe', KANON_FARBEN[(e.nr - 1) % KANON_FARBEN.length]);
    h.textContent = '①②③④⑤⑥⑦⑧⑨'[e.nr - 1] + ' setzt ein';
    h.style.left = (f.dx + bb.visualBounds.x) + 'px';
    h.style.top = (f.dy + bb.barBounds.visualBounds.y - 30) + 'px';
    f.box.appendChild(h);
    setTimeout(() => h.remove(), 1600);
}

// Knopf einer Stimme kurz aufblitzen lassen (jeder gesungene Ton)
function knopfBlitz(i) {
    const k = document.getElementById('voice-btn-' + i);
    if (!k) return;
    k.classList.remove('blitz');
    void k.offsetWidth;   // Animation neu starten
    k.classList.add('blitz');
}

// Ton-genau: bei jedem neuen gesungenen Ton einer hörbaren Kanon-Spur blitzt ihr Knopf
const kanonLetzterSchlag = new Map();
api.playerPositionChanged.on(e => {
    if (!kanonInfo || api.playerState !== 1) return;
    [...kanonInfo.einsaetze.map(x => x.index), ...kanonInfo.ostinato].forEach(i => {
        if (!(activeTracks.has(i) && (!kanonAn || kanonInfo.ostinato.includes(i) || kanonDrin.has(i)))) { kanonLetzterSchlag.delete(i); return; }
        const fund = api.tickCache.findBeat(new Set([i]), e.currentTick);
        const b = fund && fund.beat;
        if (!b || kanonLetzterSchlag.get(i) === b) return;
        kanonLetzterSchlag.set(i, b);
        if (!b.isRest) knopfBlitz(i);
    });
});
api.playerPositionChanged.on(e => {
    if (!kanonInfo) return;
    // Marken nur bei merklicher Bewegung neu setzen, nicht bei jeder Meldung
    if (Math.abs(e.currentTick - kanonMarkenTick) < 60) return;
    kanonMarkenTick = e.currentTick;
    kanonMarken(e.currentTick);
});
api.renderFinished.on(() => { kanonMarkenTick = -1; kanonMarken(); });

// „② setzt ein“ in den Noten in der Farbe der Stimme (alphaTab zeichnet Liedtext-Worte schwarz;
// die Notenteile kommen nach und nach ins SVG, darum beobachten)
function kanonTexteFaerben() {
    if (!kanonInfo) return;
    document.querySelectorAll('#alphaTab svg text').forEach(t => {
        const m = /^([①②③④⑤⑥⑦⑧⑨]) setzt ein$/.exec(t.textContent);
        if (m) t.style.fill = KANON_FARBEN['①②③④⑤⑥⑦⑧⑨'.indexOf(m[1]) % KANON_FARBEN.length];
    });
}
new MutationObserver(() => kanonTexteFaerben())
    .observe(document.getElementById('alphaTab'), { childList: true, subtree: true });

function strophenErmitteln() {
    strophenBereiche = [];
    // Kanon: keine Wahl in der Kopfzeile, bedient wird über die Stimmenleiste (kanonErmitteln)
    const kanon = kanonErmitteln();
    loopAnwenden();
    if (kanon) return strophenWahlZeigen([]);
    const verse = Math.max(1, ...Array.from(gesangPartitur.matchAll(/<lyric[^>]*number="(\d+)"/g), m => +m[1]));
    if (api.score && api.tickCache && verse > 1) {
        const mbs = api.score.masterBars;
        const anfang = mbs.find(m => m.isRepeatStart) || (mbs.some(m => m.repeatCount > 0) ? mbs[0] : null);
        if (anfang) {
            const takte = api.tickCache.masterBars;
            const starts = takte.filter(t => t.masterBar.index === anfang.index).map(t => t.start);
            if (starts.length > 1) starts.forEach((s, i) => strophenBereiche.push(
                { start: s, ende: i + 1 < starts.length ? starts[i + 1] : takte[takte.length - 1].end }));
        }
    }
    strophenWahlZeigen(strophenBereiche);
}

// Auswahl in der Kopfzeile: Strophen (beim Kanon keine, siehe kanonErmitteln)
function strophenWahlZeigen(bereiche) {
    strophenBereiche = bereiche;
    const wahl = document.getElementById('stropheSelect');
    const n = strophenBereiche.length;
    const mindestens = 2;
    wahl.parentNode.hidden = n < mindestens;
    wahl.setAttribute('aria-label', 'Strophe');
    // Handy: kurz („Alle“, „Str. 2“), sonst ausgeschrieben
    const kurz = matchMedia('(max-width: 600px)').matches;
    wahl.innerHTML = `<option value="0">${kurz ? 'Alle' : 'Alle Strophen'}</option>` +
        strophenBereiche.map((_, i) => `<option value="${i + 1}">${kurz ? 'Str.' : 'Strophe'} ${i + 1}</option>`).join('');
    const gemerkt = +(strophenGemerkt()[lastLoadedFile] || 0);
    strophe = gemerkt <= n && n >= mindestens ? gemerkt : 0;
    wahl.value = String(strophe);
    wahl.classList.toggle('gewaehlt', strophe > 0);
    stropheAnwenden(false);
}

function stropheWaehlen(nr) {
    strophe = nr;
    const g = strophenGemerkt();
    if (nr) g[lastLoadedFile] = nr; else delete g[lastLoadedFile];
    try { localStorage.setItem(STROPHE_KEY, JSON.stringify(g)); } catch (e) {}
    document.getElementById('stropheSelect').classList.toggle('gewaehlt', nr > 0);
    stropheAnwenden(true);
}

/* Strophe an alphaTab geben (nur ohne Bereich; der Bereich gilt vor der Strophe).
   springen: Strich bzw. laufende Wiedergabe in die Strophe holen, wenn sie außerhalb steht. */
function stropheAnwenden(springen) {
    const b = strophe ? strophenBereiche[strophe - 1] : null;
    if (!bereich) {
        if (b) {
            const range = new alphaTab.synth.PlaybackRange();
            range.startTick = b.start;
            range.endTick = b.ende - 50;
            api.playbackRange = range;
        } else {
            api.playbackRange = null;
        }
        if (b && springen) {
            const t = api.tickPosition;
            if (t < b.start || t >= b.ende) {
                if (api.playerState === 1) sprungPlanen(b.start); else api.tickPosition = b.start;
            }
        }
    }
    loopAnwenden();
}

api.midiLoaded.on(() => strophenErmitteln());

/** „Blitz“ (@dd 20261108): nach einer Sekunde blitzt es vom Symbol aus auf, jetzt darf man loslassen */
function blitz(el) {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const f = document.createElement('div');
    f.style.cssText = 'position:fixed;inset:0;z-index:9999;pointer-events:none;background:radial-gradient(circle at '
        + x + 'px ' + y + 'px, rgba(255,250,215,.98) 0, rgba(255,214,90,.75) 46px, rgba(255,200,60,.25) 22vmax, rgba(255,255,255,0) 60vmax)';
    document.body.appendChild(f);
    f.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 1200, easing: 'cubic-bezier(.2,.6,.3,1)' }).onfinish = () => f.remove();
    el.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.3) rotate(-6deg)' }, { transform: 'scale(1)' }], { duration: 700, easing: 'ease-out' });
    try { if (navigator.vibrate) navigator.vibrate(30); } catch (e) { /* iPhone kennt das nicht */ }
}

/* Geheimer Zugang zur Live-Begleitung (@dd 20261107, wie „Office“ im Verein): eine Sekunde langes Drücken auf das
   Symbol oben links öffnet begleitung.html für das gewählte Lied, wenn es dazu einen Ablauf gibt (<Lied>.ablauf.json).
   Normales Antippen tut nichts anderes als vorher. Nicht sichtbar, nur für die, die es wissen. */
(function () {
    const el = document.querySelector('.topbar .brand');
    if (!el) return;
    // Nach einer Sekunde wird das Symbol umrandet, gewechselt wird erst beim Loslassen (sonst trifft das Loslassen
    // auf der neuen Seite ein Bedienelement)
    let uhr = null, ziel = null;
    el.style.webkitTouchCallout = 'none';
    el.draggable = false;
    const ab = () => { clearTimeout(uhr); uhr = null; ziel = null; el.style.outline = ''; };
    el.addEventListener('pointerdown', e => {
        if (e.button > 0) return;
        ab();
        uhr = setTimeout(async () => {
            const lied = document.getElementById('songSelect')?.value || 'Bereit.musicxml';
            try {
                const r = await fetch(lied.replace(/\.musicxml$/i, '.ablauf.json'), { method: 'HEAD', cache: 'no-cache' });
                if (!r.ok || !uhr) return;
            } catch (err) { return; }
            ziel = 'begleitung.html?lied=' + encodeURIComponent(lied);
            el.style.outline = '3px solid #ffd25a';
            blitz(el);
        }, 500);   // halbe Sekunde (@dd 20261108)
    });
    el.addEventListener('pointerup', () => { const z = ziel; ab(); if (z) location.href = z; });
    ['pointercancel', 'pointerleave'].forEach(t => el.addEventListener(t, ab));
    el.addEventListener('contextmenu', e => e.preventDefault());
})();

/* Liedliste (@dd 20261208): eigene Liste auf allen Geräten statt der eingebauten Auswahl.
   Handy: die iOS-Auswahl ist bei vielen Liedern sehr lang, und beim Scrollen wählt man leicht aus Versehen.
   Gewählt wird darum nur mit "click" (den schickt der Browser nach einem Wischen nicht).
   Je Gerät gemerkt (localStorage chorTrainerListe): die Reihenfolge (Griff links ziehen, Tastatur Alt+↑/↓) und der
   Ordner „weg“ für Lieder, die man gerade nicht braucht (Knopf „weg“, zurück mit „zurück“). „weg“ steht
   zugeklappt unten in der Liste; diese Lieder lädt der Trainer auch nicht für offline vor.
   Das <select> bleibt die Datenquelle (Zugang, Kanons, gesperrte Lieder kommen von dort). */

function listeLaden() {
    try {
        const v = JSON.parse(localStorage.getItem('chorTrainerListe'));
        if (v && typeof v === 'object') return { reihe: v.reihe || [], weg: v.weg || [], auf: !!v.auf };
    } catch (e) {}
    return { reihe: [], weg: [], auf: false };
}
function listeSpeichern(l) { try { localStorage.setItem('chorTrainerListe', JSON.stringify(l)); } catch (e) {} }
function istLiedOption(o) { return o.value.endsWith('.musicxml') && !o.disabled; }

// Reihenfolge und „weg“ aufs <select> anwenden (nach Zugang und Kanons, die Einträge hinzufügen und entfernen).
// Lieder, die noch nie verschoben wurden (neu dazugekommen), stehen oben.
function listeAnwenden() {
    const select = document.getElementById('songSelect');
    if (!select) return;
    const l = listeLaden();
    const lieder = Array.from(select.options).filter(istLiedOption);
    if (!lieder.length) return;
    const platz = w => l.reihe.indexOf(w);
    const sortiert = lieder.map((o, i) => [o, i])
        .sort((a, b) => (platz(a[0].value) - platz(b[0].value)) || (a[1] - b[1])).map(x => x[0]);
    const gewaehlt = select.value;
    const start = Array.from(select.options).indexOf(lieder[0]);
    lieder.forEach(o => o.remove());
    sortiert.forEach((o, k) => select.add(o, start + k));
    select.value = gewaehlt;
    lieder.forEach(o => {
        o.hidden = l.weg.includes(o.value);
        if (o.hidden) o.dataset.weg = ''; else delete o.dataset.weg;
    });
}

(function liedListe() {
    const select = document.getElementById('songSelect');
    const wrap = select?.closest('.songwrap');
    if (!wrap) return;
    const touch = matchMedia('(hover: none) and (pointer: coarse)').matches;
    document.body.classList.add('eigene-liste');
    if (touch) document.body.classList.add('touch-liste');
    let schleier = null, liste = null;
    function zu(zurueck) {
        if (!schleier) return;
        schleier.remove();
        schleier = liste = null;
        document.removeEventListener('keydown', taste, true);
        if (zurueck) select.focus();
    }
    // Sichtbare Reihenfolge, dazu (dahinter) gemerkte Lieder, die gerade nicht in der Liste stehen
    function reiheMerken(sichtbar) {
        const l = listeLaden();
        l.reihe = [...sichtbar, ...l.reihe.filter(w => !sichtbar.includes(w))];
        listeSpeichern(l);
        listeAnwenden();
    }
    const reiheAusListe = () =>
        Array.from(liste.querySelectorAll('.liedliste-zeile.beweglich:not(.weg)'), z => z.dataset.wert);
    const fokusAuf = (wert, teil = '.liedliste-name') =>
        liste?.querySelector(`.liedliste-zeile[data-wert="${CSS.escape(wert)}"] ${teil}`)?.focus({ preventScroll: true });

    function fuellen() {
        const l = listeLaden();
        const oben = liste.scrollTop;
        liste.textContent = '';
        let aktiv = null;
        const wegZeilen = [];
        for (const o of select.options) {
            const lied = istLiedOption(o);
            const weg = lied && o.hidden;
            const z = document.createElement('div');
            z.className = 'liedliste-zeile';
            z.dataset.wert = o.value;
            if (lied && !weg) {
                z.classList.add('beweglich');
                const g = document.createElement('span');
                g.className = 'liedliste-griff';
                g.title = 'Ziehen: Reihenfolge ändern (Tastatur: Alt+↑/↓)';
                g.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/></svg>';
                g.addEventListener('pointerdown', ziehen);
                z.appendChild(g);
            }
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'liedliste-name';
            // Kanons: Name ohne „Kanon:“, dafür eine eigene Marke in der Zeile
            const kanon = o.dataset.kanon !== undefined;
            b.textContent = kanon ? o.text.replace(/^Kanon:\s*/, '') : o.text;
            b.setAttribute('role', 'option');
            if (o.disabled) { b.disabled = true; z.classList.add('gesperrt'); }
            if (o.selected) { z.classList.add('aktiv'); b.setAttribute('aria-selected', 'true'); aktiv = z; }
            b.addEventListener('click', () => {
                zu(!touch);
                if (o.disabled || o.selected) return;
                select.value = o.value;
                select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            z.appendChild(b);
            if (kanon) {
                const m = document.createElement('span');
                m.className = 'liedliste-kanon';
                m.textContent = 'Kanon';
                z.appendChild(m);
            }
            if (lied) {
                const w = document.createElement('button');
                w.type = 'button';
                w.className = 'liedliste-weg';
                w.textContent = weg ? 'zurück' : 'weg';
                w.title = weg ? 'Zurück in die Liste' : 'In den Ordner „weg“ (nur auf diesem Gerät)';
                w.addEventListener('click', e => {
                    e.stopPropagation();
                    const l2 = listeLaden();
                    l2.weg = weg ? l2.weg.filter(v => v !== o.value) : [...l2.weg, o.value];
                    listeSpeichern(l2);
                    listeAnwenden();
                    fuellen();
                    fokusAuf(o.value, '.liedliste-weg');
                });
                z.appendChild(w);
            }
            if (weg) { z.classList.add('weg'); wegZeilen.push(z); } else liste.appendChild(z);
        }
        if (wegZeilen.length) {
            const kopf = document.createElement('button');
            kopf.type = 'button';
            kopf.className = 'liedliste-wegkopf' + (l.auf ? ' auf' : '');
            kopf.setAttribute('aria-expanded', String(l.auf));
            kopf.title = 'Lieder, die du weggelegt hast (nur auf diesem Gerät)';
            kopf.innerHTML = `<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>weg <small>${wegZeilen.length}</small>`;
            kopf.addEventListener('click', () => {
                const l2 = listeLaden();
                l2.auf = !l2.auf;
                listeSpeichern(l2);
                fuellen();
                liste.querySelector('.liedliste-wegkopf')?.focus({ preventScroll: true });
                if (l2.auf) liste.lastElementChild.scrollIntoView({ block: 'nearest' });
            });
            liste.appendChild(kopf);
            if (l.auf) wegZeilen.forEach(z => liste.appendChild(z));
        }
        liste.scrollTop = oben;
        return aktiv;
    }

    // Ziehen am Griff: die Zeile wandert sofort mit. Der Zeiger hängt an der Liste (die Zeile selbst
    // wird im Dokument umgesteckt und verlöre ihn). Jedes Ziehen endet sicher: loslassen, abbrechen,
    // Zeiger verloren oder Fenster verlassen.
    function ziehen(e) {
        if (e.button > 0 || !liste) return;
        e.preventDefault();
        e.stopPropagation();
        const zeile = e.currentTarget.parentNode;
        const kasten = liste;
        try { kasten.setPointerCapture(e.pointerId); } catch (_) {}
        zeile.classList.add('zieht');
        kasten.classList.add('beim-ziehen');
        let y = e.clientY, fertig = false;
        function platzieren() {
            const andere = Array.from(kasten.querySelectorAll('.liedliste-zeile.beweglich:not(.weg)')).filter(z => z !== zeile);
            const vor = andere.find(z => { const r = z.getBoundingClientRect(); return y < r.top + r.height / 2; });
            if (vor) { if (zeile.nextElementSibling !== vor) kasten.insertBefore(zeile, vor); }
            else if (andere.length && andere[andere.length - 1].nextElementSibling !== zeile) andere[andere.length - 1].after(zeile);
        }
        // Am Rand der Liste weiterrollen
        const rollen = setInterval(() => {
            const r = kasten.getBoundingClientRect();
            if (y < r.top + 28) kasten.scrollTop -= 8;
            else if (y > r.bottom - 28) kasten.scrollTop += 8;
            else return;
            platzieren();
        }, 30);
        const bewegen = ev => { y = ev.clientY; platzieren(); };
        const enden = ['pointerup', 'pointercancel', 'lostpointercapture'];
        function ende() {
            if (fertig) return;
            fertig = true;
            clearInterval(rollen);
            kasten.removeEventListener('pointermove', bewegen);
            enden.forEach(t => kasten.removeEventListener(t, ende));
            window.removeEventListener('blur', ende);
            zeile.classList.remove('zieht');
            kasten.classList.remove('beim-ziehen');
            if (kasten === liste) reiheMerken(reiheAusListe());
        }
        kasten.addEventListener('pointermove', bewegen);
        enden.forEach(t => kasten.addEventListener(t, ende));
        window.addEventListener('blur', ende);
    }

    // Tastatur: ↑/↓ wandern, Alt+↑/↓ verschiebt das Lied, Tab bleibt in der Liste, Esc schließt
    function verschieben(wert, schritt) {
        const reihe = reiheAusListe();
        const i = reihe.indexOf(wert), j = i + schritt;
        if (i < 0 || j < 0 || j >= reihe.length) return;
        [reihe[i], reihe[j]] = [reihe[j], reihe[i]];
        reiheMerken(reihe);
        fuellen();
        fokusAuf(wert);
        document.activeElement?.scrollIntoView({ block: 'nearest' });
    }
    function taste(e) {
        if (!liste) return;
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); zu(true); return; }
        const hier = document.activeElement;
        const drin = liste.contains(hier);
        if (e.key === ' ' || e.key === 'Enter') { if (drin) e.stopPropagation(); return; }   // nicht Play/Pause
        if (e.key === 'Tab') {
            const alle = Array.from(liste.querySelectorAll('button:not(:disabled)'));
            if (!alle.length) return;
            e.preventDefault();
            e.stopPropagation();
            const i = alle.indexOf(hier);
            alle[(i < 0 ? 0 : i + (e.shiftKey ? alle.length - 1 : 1)) % alle.length].focus();
            return;
        }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.stopPropagation();
        e.preventDefault();
        const schritt = e.key === 'ArrowDown' ? 1 : -1;
        if (e.altKey && hier?.classList.contains('liedliste-name')) return verschieben(hier.parentNode.dataset.wert, schritt);
        const knoepfe = Array.from(liste.querySelectorAll('.liedliste-name:not(:disabled), .liedliste-wegkopf'));
        const i = knoepfe.indexOf(hier);
        const ziel = knoepfe[i < 0 ? 0 : Math.max(0, Math.min(knoepfe.length - 1, i + schritt))];
        ziel?.focus({ preventScroll: true });
        ziel?.scrollIntoView({ block: 'nearest' });
    }

    function auf(perTaste) {
        if (schleier) return zu();
        schleier = document.createElement('div');
        schleier.className = 'liedliste-schleier';
        liste = document.createElement('div');
        liste.className = 'liedliste';
        liste.setAttribute('role', 'listbox');
        liste.setAttribute('aria-label', 'Lied wählen');
        // Unter der Leiste, so hoch wie Platz ist; am Rechner unter dem Liedfeld
        const r = wrap.getBoundingClientRect();
        const oben = Math.round(r.bottom + 4);
        liste.style.top = oben + 'px';
        liste.style.maxHeight = `calc(100dvh - ${oben + 12}px - var(--safe-b, 0px))`;
        if (!touch) {
            const breite = Math.min(420, innerWidth - 16);
            liste.style.left = Math.max(8, Math.min(r.left, innerWidth - breite - 8)) + 'px';
            liste.style.right = 'auto';
            liste.style.width = breite + 'px';
        }
        schleier.appendChild(liste);
        // Tipp neben die Liste schließt sie
        schleier.addEventListener('click', e => { if (e.target === schleier) zu(); });
        document.body.appendChild(schleier);
        document.addEventListener('keydown', taste, true);
        const aktiv = fuellen();
        // Aktuelles Lied sichtbar, ohne die Seite zu verschieben
        if (aktiv) liste.scrollTop = aktiv.offsetTop - liste.clientHeight / 2 + aktiv.offsetHeight / 2;
        if (perTaste) (aktiv?.querySelector('.liedliste-name') || liste.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    }
    wrap.addEventListener('click', e => { e.preventDefault(); auf(); });
    // Tastatur am Liedfeld öffnet die eigene Liste statt der eingebauten
    select.addEventListener('keydown', e => {
        if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); auf(true); }
    });
    select.addEventListener('mousedown', e => e.preventDefault());
})();
