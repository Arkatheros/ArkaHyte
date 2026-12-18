/* Setup wizard: case display, HWiNFO check, sensor mapping, hardware captions.
   Host messages: state (once), hwinfo (every 2 s), saveFailed, configExported / configFailed. Without a WebView2 host the page
   runs in design mode with sample data. */
(() => {
	'use strict';

	const host = window.chrome && window.chrome.webview ? window.chrome.webview : null;
	const LAST_STEP = 11;
	const GAME_VIEW_STEP = 5;
	const APPEARANCE_STEP = 8;
	const LAYOUT_STEP = 9;
	const HOME_STEP = 10;

	/* Widgets fed by HWiNFO. Suggestions: entries of the right unit whose sensor matches, label
	   patterns tried in order (English and French HWiNFO names). */
	const METRICS = [
		{ key: 'cpuTemp', name: 'Température CPU', unit: '°C', sensor: /cpu/i, labels: [/tctl|tdie/i, /package|boîtier/i, /cpu.*(temp|tempé)/i, /core.*max/i] },
		{ key: 'cpuPower', name: 'Consommation CPU', unit: 'W', sensor: /cpu/i, labels: [/total.*cpu|cpu.*total|totale du cpu/i, /package power/i, /power|consommation|puissance/i] },
		{ key: 'gpuTemp', name: 'Température GPU', unit: '°C', sensor: /gpu/i, strict: true, labels: [/^gpu temperature$|^température gpu$/i, /^(gpu )?temp/i, /temp/i] },
		{ key: 'gpuPower', name: 'Consommation GPU', unit: 'W', sensor: /gpu/i, strict: true, labels: [/^gpu power$|gpu consommation|consommation d'énergie gpu/i, /power|consommation|puissance/i] },
		{ key: 'gpuLoad', name: 'Charge GPU', unit: '%', sensor: /gpu/i, strict: true, labels: [/core load|charge du c/i, /gpu (load|utili)/i, /load|charge|utili/i] },
		{ key: 'gpuVram', name: 'Mémoire GPU', unit: '%', sensor: /gpu/i, strict: true, labels: [/memory usage|utilisation de la mémoire/i, /memory|mémoire/i] },
		// HWiNFO's own PresentMon sensor first (no extra tool), RTSS otherwise; only filled in games,
		// so not counted as missing. Frames the game renders (Presented) before the ones the monitor
		// shows (Displayed), which never exceed its refresh rate
		{ key: 'gpuFps', name: 'FPS en jeu', unit: 'FPS', sensor: /./, labels: [/presented.*avg|framerate \(presented\)/i, /presented/i, /displayed.*avg|framerate \(displayed\)/i, /displayed/i, /^framerate$/i, /^(framerate|fps)/i, /framerate|fps|images/i], optional: true },
		// Game view extras: computed from the framerate when left out
		{ key: 'gpuFpsLow', name: 'FPS 1 % low', unit: 'FPS', sensor: /./, labels: [/presented.*1\s?%\s*low/i, /presented.*1\s?%|1\s?%.*presented/i, /displayed.*1\s?%|1\s?%.*displayed/i, /1\s?%\s*low/i, /1\s?%/i], optional: true },
		{ key: 'gpuFrameTime', name: 'Temps de frame', unit: 'ms', sensor: /presentmon|rtss/i, labels: [/frame ?time.*presented.*avg/i, /frame ?time.*displayed.*avg/i, /frame ?time.*presented/i, /frame ?time.*displayed/i, /frame ?time|frametime|temps (de |d')?(trame|image|frame)/i], optional: true }
	];

	const $ = id => document.getElementById(id);
	const pages = [...document.querySelectorAll('.page')];
	const stepButtons = [...document.querySelectorAll('#steps button')];

	const model = {
		step: 0,
		state: null,
		hwinfo: { running: false, entries: [], matches: {} },
		caseScreen: null,
		// Per widget: chosen entry key ('sensor|label' or '') and whether the user picked it
		sensors: {},
		hardwareFilled: false,
		// Opened from the tray once set up: the pages are settings, saved without the summary step
		settingsMode: false
	};

	const keyOf = entry => entry.sensor + '|' + entry.label;

	function send(message) {
		if (host) {
			host.postMessage(message);
		}
	}

	// ---------- Navigation ----------

	function goTo(step) {
		const last = model.settingsMode ? LAST_STEP - 1 : LAST_STEP;
		// Leaving the Layout step: the case screen goes back to its usual view, the edited layout kept
		if (model.step === LAYOUT_STEP && step !== LAYOUT_STEP && layoutTouched) {
			previewLayout(null);
		}
		// Leaving the Maison step: the case screen goes back to its usual view, the page set up kept
		if (model.step === HOME_STEP && step !== HOME_STEP && homeSetup.touched) {
			previewHome(false);
		}
		model.step = Math.max(0, Math.min(last, step));
		pages.forEach((page, index) => page.classList.toggle('current', index === model.step));
		stepButtons.forEach((button, index) => {
			button.classList.toggle('current', index === model.step);
			button.classList.toggle('done', !model.settingsMode && index < model.step);
		});
		$('back').disabled = model.step === 0;
		$('nextLabel').textContent = model.settingsMode ? 'Enregistrer' : model.step === LAST_STEP ? 'Enregistrer et redémarrer' : 'Suivant';
		// The save icon only when the button saves
		$('next').classList.toggle('saves', model.settingsMode || model.step === LAST_STEP);
		// The map is measured from its box, which has no size while its page is hidden
		if (model.step === 0 && model.state) {
			renderScreens();
		}
		if (model.step === LAST_STEP) {
			renderSummary();
		}
		// Game view step: the applications open now, to add one as a game
		if (model.step === GAME_VIEW_STEP) {
			send({ type: 'listProcesses' });
		}
		// The crop stage, like the map, is measured from its box
		if (model.step === APPEARANCE_STEP) {
			renderCrop();
		}
		// Maison: the entities are read when the step opens (address and token already saved)
		if (model.step === HOME_STEP && !homeSetup.catalog && !homeSetup.reading && homeSetup.url && homeSetup.hasToken) {
			readHomeCatalog();
		}
	}

	window.addEventListener('resize', () => {
		if (model.step === 0 && model.state) {
			renderScreens();
		}
		if (model.step === APPEARANCE_STEP) {
			renderCrop();
		}
	});

	stepButtons.forEach((button, index) => button.addEventListener('click', () => goTo(index)));
	$('back').addEventListener('click', () => goTo(model.step - 1));
	$('next').addEventListener('click', () => (model.settingsMode || model.step === LAST_STEP ? save() : goTo(model.step + 1)));
	$('close').addEventListener('click', () => send({ type: 'close' }));

	function setMode(settings) {
		model.settingsMode = settings;
		document.body.classList.toggle('settings-mode', settings);
		$('close').hidden = !settings;
		const name = settings ? 'Paramètres' : 'Configuration';
		document.querySelector('.brand-sub').textContent = name;
		document.title = 'Arka Hyte · ' + name;
		goTo(model.step);
	}

	function showFootStatus(message, bad) {
		const status = $('footStatus');
		status.textContent = message;
		status.classList.toggle('bad', Boolean(bad));
	}
	$('skip').addEventListener('click', () => send({ type: 'skip' }));
	// The host shows Windows' file dialogs; an import restarts the display, which closes this window
	$('exportConfig').addEventListener('click', () => {
		showFootStatus('');
		send({ type: 'exportConfig' });
	});
	$('importConfig').addEventListener('click', () => {
		showFootStatus('');
		send({ type: 'importConfig' });
	});
	$('identify').addEventListener('click', () => send({ type: 'identify' }));
	$('startHwInfo').addEventListener('click', () => send({ type: 'startHwInfo' }));
	$('configureHwInfo').addEventListener('click', () => {
		$('configureHwInfo').disabled = true;
		showConfigureStatus('Configuration en cours : HWiNFO va se fermer puis se relancer…', '');
		send({ type: 'configureHwInfo' });
		if (!host) {
			setTimeout(() => onHwInfoConfigured({ result: { ok: true, added: ['CPU [#0]: AMD Ryzen 7 9800X3D | Average Effective Clock'], discovered: 412 } }), 1500);
		}
	});

	function showConfigureStatus(text, level) {
		const status = $('configureStatus');
		status.hidden = false;
		status.className = 'status ' + level;
		status.textContent = text;
	}

	const CONFIGURE_ERRORS = {
		declined: 'Autorisation refusée : HWiNFO n’a pas été modifié.',
		notInstalled: 'HWiNFO est introuvable sur ce PC.',
		gadgetOff: 'Gadget n’est pas activé dans HWiNFO (étape 2).',
		noReadings: 'HWiNFO n’a rien transmis à Gadget pendant la découverte : rien n’a été changé. Vérifiez qu’il démarre bien, Gadget activé (étape 2).',
		failed: 'La configuration a échoué : voir le journal (menu de l’icône › Ouvrir le dossier des journaux).'
	};

	function onHwInfoConfigured(message) {
		$('configureHwInfo').disabled = false;
		const result = message.result || { ok: false, error: message.error };
		if (!result.ok) {
			showConfigureStatus(CONFIGURE_ERRORS[result.error] || CONFIGURE_ERRORS.failed, 'bad');
			return;
		}
		const added = result.added || [];
		showConfigureStatus(added.length
			? added.length + ' valeur' + (added.length > 1 ? 's' : '') + ' ajoutée' + (added.length > 1 ? 's' : '') + ' à Gadget (' + result.discovered + ' disponibles dans HWiNFO).'
			: 'Rien à ajouter : les valeurs utiles étaient déjà transmises à Gadget.', '');
	}
	$('downloadHwInfo').addEventListener('click', () => send({ type: 'openHwInfoSite' }));
	$('useDetected').addEventListener('click', () => fillHardware(model.state.detected));

	// ---------- Weather ----------
	// The place picked here: { place, latitude, longitude }, null until one is chosen or loaded
	let weatherPlace = null;

	function searchPlaces() {
		const query = $('placeQuery').value.trim();
		if (query.length < 2) {
			return;
		}
		$('placeStatus').className = 'status';
		$('placeStatus').textContent = 'Recherche…';
		send({ type: 'searchPlace', query });
		if (!host) {
			onPlaces({ places: [
				{ name: 'Lyon', detail: 'Auvergne-Rhône-Alpes, France', latitude: 45.75, longitude: 4.85 },
				{ name: 'Lyons', detail: 'Colorado, États-Unis', latitude: 40.22, longitude: -105.27 }
			] });
		}
	}

	function onPlaces(message) {
		const list = $('places');
		list.textContent = '';
		const places = message.places || [];
		const status = $('placeStatus');
		if (message.failed) {
			status.className = 'status bad';
			status.textContent = 'Recherche impossible : connexion internet ?';
		} else if (!places.length) {
			status.className = 'status warn';
			status.textContent = 'Aucune ville trouvée.';
		} else {
			status.textContent = '';
		}
		for (const place of places) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'place';
			button.innerHTML = '<span></span><small></small>';
			button.firstChild.textContent = place.name;
			button.lastChild.textContent = place.detail;
			button.addEventListener('click', () => {
				weatherPlace = { place: place.name, latitude: place.latitude, longitude: place.longitude };
				$('weatherEnabled').checked = true;
				[...list.children].forEach((b) => b.classList.toggle('selected', b === button));
				renderPlaceStatus();
			});
			list.append(button);
		}
	}

	function renderPlaceStatus() {
		const status = $('placeStatus');
		if (weatherPlace) {
			status.className = 'status';
			status.textContent = 'Ville choisie : ' + weatherPlace.place + '.';
		}
	}

	$('placeSearch').addEventListener('click', searchPlaces);
	$('placeQuery').addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			searchPlaces();
		}
	});

	// ---------- Case display ----------

	function sameSize(screen, size) {
		return (screen.width === size.width && screen.height === size.height)
			|| (screen.width === size.height && screen.height === size.width);
	}

	// Configured size first, then a very elongated screen (the Y70 panel is 3.75:1)
	function guessCaseScreen(screens, caseSize) {
		return screens.find(s => sameSize(s, caseSize))
			|| screens.find(s => Math.max(s.width, s.height) / Math.min(s.width, s.height) >= 3)
			|| null;
	}

	function renderScreens() {
		const screens = model.state.screens;
		const map = $('screenMap');
		map.textContent = '';
		const left = Math.min(...screens.map(s => s.x));
		const top = Math.min(...screens.map(s => s.y));
		const right = Math.max(...screens.map(s => s.x + s.width));
		const bottom = Math.max(...screens.map(s => s.y + s.height));
		const pad = 16;
		const scale = Math.min((map.clientWidth - 2 * pad) / (right - left), (map.clientHeight - 2 * pad) / (bottom - top));
		const offsetX = (map.clientWidth - (right - left) * scale) / 2;
		const offsetY = (map.clientHeight - (bottom - top) * scale) / 2;

		for (const screen of screens) {
			const tile = document.createElement('button');
			tile.type = 'button';
			tile.className = 'screen' + (screen === model.caseScreen ? ' selected' : '');
			tile.style.left = offsetX + (screen.x - left) * scale + 1 + 'px';
			tile.style.top = offsetY + (screen.y - top) * scale + 1 + 'px';
			tile.style.width = screen.width * scale - 2 + 'px';
			tile.style.height = screen.height * scale - 2 + 'px';
			const number = document.createElement('span');
			number.className = 'screen-number';
			number.textContent = screen.number;
			const size = document.createElement('span');
			size.textContent = screen.width + ' × ' + screen.height;
			tile.append(number, size);
			const tag = screen === model.caseScreen ? 'Boîtier' : (screen.primary ? 'Principal' : '');
			if (tag) {
				const label = document.createElement('span');
				label.className = 'screen-tag';
				label.textContent = tag;
				tile.append(label);
			}
			tile.title = screen.name;
			tile.addEventListener('click', () => {
				model.caseScreen = screen;
				renderScreens();
			});
			map.append(tile);
		}

		const status = $('screenStatus');
		const selected = model.caseScreen;
		if (!selected) {
			status.className = 'status warn';
			status.textContent = 'Aucun écran choisi : l\'affichage attendra un écran de '
				+ model.state.caseSize.width + ' × ' + model.state.caseSize.height + '.';
			return;
		}
		const twins = screens.filter(s => s !== selected && sameSize(s, selected));
		if (selected.primary) {
			status.className = 'status bad';
			status.textContent = 'C\'est l\'écran principal : l\'affichage le couvrirait entièrement.';
		}
		else if (twins.length) {
			status.className = 'status warn';
			status.textContent = 'L\'écran ' + twins.map(s => s.number).join(', ')
				+ ' a la même taille : Arka Hyte pourrait s\'afficher sur l\'un ou l\'autre.';
		}
		else {
			status.className = 'status';
			status.textContent = 'Écran ' + selected.number + ' (' + selected.name + ', ' + selected.width + ' × '
				+ selected.height + ') : Arka Hyte s\'y affichera.';
		}
	}

	// ---------- HWiNFO ----------

	function setCheck(element, level, html) {
		element.className = 'check ' + level;
		element.querySelector('.check-text').innerHTML = html;
	}

	function renderHwInfo() {
		const { running, entries } = model.hwinfo;
		setCheck($('checkRunning'), running ? 'ok' : 'bad',
			running ? '<b>HWiNFO</b> est lancé.' : '<b>HWiNFO</b> n\'est pas lancé.');
		setCheck($('checkGadget'), entries.length ? 'ok' : (running ? 'warn' : 'bad'),
			entries.length
				? '<b>' + entries.length + ' valeur' + (entries.length > 1 ? 's' : '') + '</b> transmise' + (entries.length > 1 ? 's' : '') + ' à Gadget.'
				: 'Aucune valeur transmise à Gadget.');
		$('startHwInfo').hidden = running || !(model.state && model.state.hwInfoPath);
	}

	// ---------- Sensors ----------

	function unitOf(entry) {
		const match = /[\d.,-]+\s*(.*)$/.exec(entry.text);
		return match ? match[1].trim() : '';
	}

	const DRIVE_PREFIX = 'drive:';
	// HWiNFO names a disk's sensors after its model: "S.M.A.R.T.: Samsung SSD 990 PRO 2TB (S73W...)"
	const DRIVE_TEMP_LABELS = [/(drive temperature|température du disque)$/i, /temp/i];
	const squeeze = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

	/**
	 * Widget rows, then one row per physical disk: its drives (C: and D: on one SSD) share a single
	 * temperature. Drives whose disk is unknown get a row of their own. Disk temperatures are optional.
	 */
	function sensorRows() {
		const disks = [];
		for (const drive of (model.state && model.state.drives) || []) {
			const same = Number.isInteger(drive.disk) && disks.find(d => d.number === drive.disk);
			if (same) {
				same.names.push(drive.name);
			}
			else {
				disks.push({ number: drive.disk, model: drive.model, names: [drive.name] });
			}
		}
		return METRICS.concat(disks.map(disk => ({
			key: Number.isInteger(disk.number) ? 'disk:' + disk.number : DRIVE_PREFIX + disk.names[0],
			name: 'Disque ' + disk.names.join(' · '),
			detail: disk.model || '',
			unit: '°C',
			disk,
			optional: true
		})));
	}

	/** Entry the current settings point to for a row; for a disk, the first of its drives that has one. */
	function configuredEntry(metric) {
		const { entries, matches } = model.hwinfo;
		const keys = metric.disk ? metric.disk.names.map(name => DRIVE_PREFIX + name) : [metric.key];
		for (const key of keys) {
			const entry = entries[matches[key]];
			if (entry) {
				return entry;
			}
		}
		return undefined;
	}

	const DISK_SENSOR = /s\.m\.a\.r\.t|drive|disk|disque|nvme|ssd/i;

	// HWiNFO ends a disk sensor name with the drive letters it holds: "... (S7YF...) [C:, D:]"
	function holdsDrive(sensor, driveName) {
		const letters = /\[([A-Z]:(?:,\s*[A-Z]:)*)\]\s*$/i.exec(sensor);
		return letters ? letters[1].toUpperCase().split(/,\s*/).includes(driveName.toUpperCase()) : false;
	}

	/** Entries that make sense for a row: same unit, and disk sensors only for a drive. */
	function fits(metric, entry) {
		return unitOf(entry) === metric.unit
			&& (!metric.disk || DISK_SENSOR.test(entry.sensor))
			// GPU values only come from a GPU sensor; a CPU temperature may come from the motherboard
			&& (!metric.strict || metric.sensor.test(entry.sensor));
	}

	function suggest(metric, entries) {
		if (metric.disk) {
			const disk = metric.disk.model ? squeeze(metric.disk.model) : '';
			const candidates = entries.filter(e => fits(metric, e)
				&& (metric.disk.names.some(name => holdsDrive(e.sensor, name)) || (disk && squeeze(e.sensor).includes(disk))));
			for (const pattern of DRIVE_TEMP_LABELS) {
				const found = candidates.find(e => pattern.test(e.label));
				if (found) {
					return found;
				}
			}
			return null;
		}
		const candidates = entries.filter(e => unitOf(e) === metric.unit && metric.sensor.test(e.sensor));
		for (const pattern of metric.labels) {
			const found = candidates.find(e => pattern.test(e.label));
			if (found) {
				return found;
			}
		}
		return null;
	}

	// Rows the user has not touched follow the configuration, or a suggestion when it matches nothing
	function updateSensorChoices() {
		const { entries, matches } = model.hwinfo;
		for (const metric of sensorRows()) {
			const current = model.sensors[metric.key] || (model.sensors[metric.key] = { choice: '', touched: false, origin: 'missing' });
			if (current.touched) {
				continue;
			}
			const configured = configuredEntry(metric);
			const suggestion = configured ? null : suggest(metric, entries);
			current.choice = configured ? keyOf(configured) : (suggestion ? keyOf(suggestion) : '');
			current.origin = configured ? 'configured' : (suggestion ? 'suggested' : 'missing');
		}
	}

	let renderedEntryKeys = null;

	function renderSensors() {
		const entries = model.hwinfo.entries;
		$('sensorsEmpty').hidden = entries.length > 0;
		const body = $('sensors').tBodies[0];
		const rows = sensorRows();
		const entryKeys = entries.map(keyOf).join('\n') + '\n' + rows.map(r => r.key).join('\n');

		// Rebuilding the lists would close an open dropdown: only when the entries themselves change
		if (entryKeys !== renderedEntryKeys) {
			renderedEntryKeys = entryKeys;
			body.textContent = '';
			rows.forEach((metric, index) => {
				if (metric.disk && (index === 0 || !rows[index - 1].disk)) {
					const heading = body.insertRow();
					heading.className = 'group';
					const cell = heading.insertCell();
					cell.colSpan = 3;
					cell.textContent = 'Températures des disques';
				}
				const row = body.insertRow();
				row.dataset.key = metric.key;
				const name = row.insertCell();
				name.textContent = metric.name;
				if (metric.detail) {
					const detail = document.createElement('span');
					detail.className = 'detail';
					detail.textContent = metric.detail;
					name.append(detail);
				}
				const tag = document.createElement('span');
				tag.className = 'tag';
				name.append(tag);
				const select = document.createElement('select');
				select.append(new Option('— Aucune —', ''));
				const current = model.sensors[metric.key] && model.sensors[metric.key].choice;
				const groups = new Map();
				for (const entry of entries) {
					if (!fits(metric, entry) && keyOf(entry) !== current) {
						continue;
					}
					if (!groups.has(entry.sensor)) {
						groups.set(entry.sensor, []);
					}
					groups.get(entry.sensor).push(entry);
				}
				if (groups.size === 0) {
					select.options[0].text = '— Aucune valeur en ' + metric.unit + ' —';
				}
				for (const [sensor, items] of groups) {
					const group = document.createElement('optgroup');
					group.label = sensor;
					items.forEach(e => group.append(new Option(e.label, keyOf(e))));
					select.append(group);
				}
				select.addEventListener('change', () => {
					model.sensors[metric.key] = { choice: select.value, touched: true, origin: 'chosen' };
					renderSensors();
				});
				row.insertCell().append(select);
				row.insertCell().className = 'num';
			});
		}

		const byKey = new Map(entries.map(e => [keyOf(e), e]));
		for (const row of body.rows) {
			if (!row.dataset.key) {
				continue;
			}
			const sensor = model.sensors[row.dataset.key];
			const select = row.cells[1].firstChild;
			if (select.value !== sensor.choice) {
				select.value = sensor.choice;
			}
			const entry = byKey.get(sensor.choice);
			row.cells[2].textContent = entry ? entry.text : '--';
			const tag = row.cells[0].querySelector('.tag');
			const labels = { configured: 'configuré', suggested: 'suggéré', missing: 'non trouvé', chosen: 'choisi' };
			const optional = rows.find(m => m.key === row.dataset.key).optional;
			tag.textContent = sensor.choice ? labels[sensor.origin] : (optional ? 'facultatif' : 'non attribué');
			tag.className = 'tag ' + (sensor.choice ? sensor.origin : (optional ? '' : 'missing'));
		}
	}

	// ---------- Hardware ----------

	const HARDWARE_FIELDS = ['cpuMaker', 'cpuModel', 'gpuMaker', 'gpuModel', 'vramTotalGb'];

	function fillHardware(hardware) {
		HARDWARE_FIELDS.forEach(field => {
			$(field).value = hardware[field] ?? '';
		});
	}

	function readHardware() {
		const hardware = {};
		HARDWARE_FIELDS.forEach(field => {
			hardware[field] = field === 'vramTotalGb' ? (Number($(field).value) || 0) : $(field).value.trim();
		});
		return hardware;
	}

	// ---------- Summary and save ----------

	function renderSummary() {
		const summary = $('summary');
		summary.textContent = '';
		const add = (level, html) => {
			const row = document.createElement('div');
			row.className = 'check ' + level;
			row.innerHTML = '<span class="mark"></span><span class="check-text">' + html + '</span>';
			summary.append(row);
		};
		const screen = model.caseScreen;
		add(screen && !screen.primary ? 'ok' : 'warn', screen
			? 'Écran du boîtier : <b>écran ' + screen.number + '</b> (' + screen.width + ' × ' + screen.height + ')'
			: 'Écran du boîtier : <b>non choisi</b>, réglage actuel conservé');
		const { running, entries } = model.hwinfo;
		add(running && entries.length ? 'ok' : 'warn', running
			? 'HWiNFO : <b>' + entries.length + '</b> valeur' + (entries.length > 1 ? 's' : '') + ' transmise' + (entries.length > 1 ? 's' : '')
			: 'HWiNFO : <b>non lancé</b>, les widgets de capteurs afficheront « -- »');
		if (entries.length) {
			const required = METRICS.filter(m => !m.optional);
			const assigned = required.filter(m => model.sensors[m.key] && model.sensors[m.key].choice).length;
			const fps = model.sensors.gpuFps && model.sensors.gpuFps.choice;
			add(assigned === required.length ? 'ok' : 'warn', 'Capteurs : <b>' + assigned + ' / ' + required.length + '</b> attribués'
				+ (fps ? ', FPS en jeu compris' : ', sans FPS en jeu'));
			const disks = sensorRows().filter(r => r.disk);
			if (disks.length) {
				const withTemp = disks.filter(r => model.sensors[r.key] && model.sensors[r.key].choice).length;
				add('ok', 'Disques : <b>' + withTemp + ' / ' + disks.length + '</b> avec leur température');
			}
		}
		else {
			add('warn', 'Capteurs : réglage actuel conservé');
		}
		const hardware = readHardware();
		const delay = $('gameAutoDelay');
		add('ok', !$('gameAutoGame').checked
			? 'Vue jeu : <b>seulement au balayage</b>, jamais automatique'
			: $('gameAutoNormal').checked
				? 'Vue jeu : automatique, retour à la vue normale <b>' + escapeHtml(delay.options[delay.selectedIndex].text) + '</b> après le passage du jeu en arrière-plan'
				: 'Vue jeu : automatique, <b>gardée</b> quand le jeu passe en arrière-plan');
		const transition = $('gameTransition');
		add('ok', 'Changement de vue : <b>' + escapeHtml(transition.options[transition.selectedIndex].text.split(' :')[0]) + '</b>');
		add('ok', layoutSummary());
		add(...homeSummary());
		add('ok', 'Jeux ajoutés : <b>' + (extraGames.length ? extraGames.map(g => escapeHtml(g.name || g.exe)).join(', ') : 'aucun') + '</b>');
		add('ok', $('energyShow').checked
			? 'Énergie : <b>' + escapeHtml(formatPrice($('energyPrice').value)) + ' €/kWh</b>, reste du PC ' + energyPartsTotal() + ' W, alimentation ' + escapeHtml($('energyEfficiency').value || '?') + ' %'
			: 'Énergie : <b>coût non affiché</b> (le compteur tourne quand même)');
		const ready = customActions.filter(a => a.name.trim() && a.target.trim());
		add('ok', 'Raccourcis : <b>' + (ready.length ? ready.map(a => escapeHtml(a.name.trim())).join(', ') : 'aucune action personnelle') + '</b>');
		const shownTheme = themes.find(t => t.id === palettes.theme);
		add('ok', 'Thème : <b>' + escapeHtml(shownTheme ? shownTheme.name : palettes.theme) + '</b>');
		add('ok', 'Couleurs : <b>' + escapeHtml(paletteSummary()) + '</b>');
		add(background.enabled && !background.frame ? 'warn' : 'ok', !background.enabled
			? 'Fond : <b>celui du thème</b>'
			: background.frame
				? 'Fond : <b>' + (background.video ? 'vidéo personnelle' : 'image personnelle') + '</b>'
				: 'Fond : <b>aucune image choisie</b>, celui du thème reste affiché');
		const weatherOn = $('weatherEnabled').checked;
		add(!weatherOn || weatherPlace ? 'ok' : 'warn', weatherOn
			? (weatherPlace ? 'Météo : <b>' + escapeHtml(weatherPlace.place) + '</b>' : 'Météo : <b>aucune ville choisie</b>, rien ne s\'affichera')
			: 'Météo : <b>non affichée</b>');
		add('ok', 'Matériel : <b>' + escapeHtml([hardware.cpuMaker, hardware.cpuModel].join(' ').trim() || '--')
			+ '</b> · <b>' + escapeHtml([hardware.gpuMaker, hardware.gpuModel].join(' ').trim() || '--') + '</b>');
	}

	function escapeHtml(text) {
		const span = document.createElement('span');
		span.textContent = text;
		return span.innerHTML;
	}

	function save() {
		const message = { type: 'save', hardware: readHardware() };
		message.weather = { enabled: $('weatherEnabled').checked };
		message.gameView = {
			autoGame: $('gameAutoGame').checked,
			autoNormal: $('gameAutoNormal').checked,
			delaySec: Number($('gameAutoDelay').value),
			transition: $('gameTransition').value,
			extraGames
		};
		message.layout = layout;
		message.home = readHome();
		message.homeToken = $('homeToken').value.trim();
		// Disconnected: the saved token is deleted (a token typed since replaces it instead)
		message.homeForget = homeSetup.forget;
		message.energy = readEnergy();
		message.background = readBackground();
		message.palette = palettes.choice;
		message.theme = palettes.theme;
		// Rows left half filled are not kept (the host checks the rest)
		message.customActions = customActions
			.filter(a => a.name.trim() && a.target.trim())
			.map(a => ({ id: a.id, name: a.name.trim(), kind: a.kind, target: a.target.trim() }));
		if (weatherPlace) {
			Object.assign(message.weather, weatherPlace);
		}
		if (model.caseScreen) {
			message.display = { width: model.caseScreen.width, height: model.caseScreen.height };
		}
		// Without HWiNFO entries nothing can be chosen: the current mapping is kept as is
		const { entries, matches } = model.hwinfo;
		if (entries.length) {
			const byKey = new Map(entries.map(e => [keyOf(e), e]));
			message.sensors = {};
			message.drives = {};
			for (const metric of sensorRows()) {
				const choice = model.sensors[metric.key].choice;
				// Unchanged rows are left out so the existing selector (wildcards included) stays;
				// a disk is unchanged only when every one of its drives already points to the choice
				const keys = metric.disk ? metric.disk.names.map(name => DRIVE_PREFIX + name) : [metric.key];
				if (choice && keys.every(key => entries[matches[key]] && keyOf(entries[matches[key]]) === choice)) {
					continue;
				}
				// FPS only exist in games, disk entries may be unchecked: an empty optional row keeps its selector
				if (metric.optional && !choice && !model.sensors[metric.key].touched) {
					continue;
				}
				const entry = byKey.get(choice);
				// PresentMon's sensor carries the foreground process name: saved without it
				const selector = entry ? { sensor: entry.sensor.replace(/\[[^\]]+\.exe\]$/i, '[*]'), label: entry.label } : null;
				if (metric.disk) {
					metric.disk.names.forEach(name => {
						message.drives[name] = selector;
					});
				}
				else {
					message.sensors[metric.key] = selector;
				}
			}
		}
		$('saveError').hidden = true;
		$('next').disabled = true;
		if (model.settingsMode) {
			showFootStatus('Enregistrement…');
		}
		send(message);
		if (!host) {
			console.log('save', message);
			dispatch({ type: 'saved' });
		}
	}

	// ---------- Energy ----------
	// Fields left empty or out of range are not sent: the saved value stays
	function readEnergy() {
		const energy = { show: $('energyShow').checked };
		const read = (id, key, parse) => {
			const input = $(id);
			const value = parse(input.value);
			if (input.value.trim() !== '' && input.checkValidity() && Number.isFinite(value)) {
				energy[key] = value;
			}
		};
		read('energyPrice', 'price', (v) => Number(v.replace(',', '.')));
		read('energyEfficiency', 'efficiency', (v) => Math.round(Number(v)));
		read('energyCpuPercent', 'cpuPercent', (v) => Math.round(Number(v)));
		read('energyGpuPercent', 'gpuPercent', (v) => Math.round(Number(v)));
		// Every part is sent, an empty or invalid one as 0: the total shown is the one saved
		energy.components = {};
		energyParts().forEach((input) => {
			energy.components[input.dataset.part] = partWatts(input);
		});
		return energy;
	}

	// Parts of the rest of the PC; the defaults add up to the former flat 40 W
	const ENERGY_PART_DEFAULTS = { motherboard: 15, memory: 6, storage: 5, fans: 6, pump: 4, lighting: 4, caseDisplay: 0, other: 0 };
	const energyParts = () => document.querySelectorAll('.energy-parts input[data-part]');
	const partWatts = (input) => {
		const value = Math.round(Number(input.value));
		return input.value.trim() !== '' && input.checkValidity() && Number.isFinite(value) ? value : 0;
	};
	const energyPartsTotal = () => Array.from(energyParts()).reduce((sum, input) => sum + partWatts(input), 0);

	function showEnergyTotal() {
		$('energyOtherTotal').textContent = energyPartsTotal() + ' W';
	}

	function showEnergy(energy) {
		$('energyShow').checked = energy.show !== false;
		$('energyPrice').value = energy.pricePerKwh;
		$('energyEfficiency').value = energy.psuEfficiency;
		$('energyCpuPercent').value = energy.cpuPercent ?? 100;
		$('energyGpuPercent').value = energy.gpuPercent ?? 100;
		// Not detailed yet: the defaults when the allowance is still the default one, otherwise all of it
		// under "Autre" so the total does not change
		const defaultsTotal = Object.values(ENERGY_PART_DEFAULTS).reduce((sum, watts) => sum + watts, 0);
		const parts = energy.components
			|| (energy.otherWatts === defaultsTotal ? ENERGY_PART_DEFAULTS : { ...Object.fromEntries(Object.keys(ENERGY_PART_DEFAULTS).map((key) => [key, 0])), other: Math.min(energy.otherWatts, 300) });
		energyParts().forEach((input) => {
			input.value = parts[input.dataset.part] ?? 0;
		});
		showEnergyTotal();
	}
	energyParts().forEach((input) => input.addEventListener('input', showEnergyTotal));

	const formatPrice = (value) => String(Number(String(value).replace(',', '.'))).replace('.', ',');

	// ---------- Layout: the case screen's bands per view, top to bottom ----------
	// Ids shared with console.js (LAYOUT_VIEWS) and LayoutSettings (C#), in their default order
	const BANDS = {
		normal: [
			{ id: 'clock', name: 'Horloge', detail: 'date, heure, météo' },
			{ id: 'cpu', name: 'Processeur', detail: 'compteur, fréquence, coût du jour, température' },
			{ id: 'gpu', name: 'Carte graphique', detail: 'charge, mémoire vidéo, température' },
			{ id: 'memory', name: 'Mémoire et disques', detail: 'mémoire vive, espace libre' },
			{ id: 'network', name: 'Réseau', detail: 'Wi-Fi, débits, test de débit' },
			{ id: 'media', name: 'Lecture en cours', detail: 'pochette, commandes' }
		],
		game: [
			{ id: 'header', name: 'Horloge et jeu', detail: 'heure, nom du jeu, durée' },
			{ id: 'fps', name: 'FPS', detail: 'cadran, 1 % low, courbe de 60 s' },
			{ id: 'gpu', name: 'Carte graphique', detail: 'charge, mémoire vidéo, température' },
			{ id: 'cpu', name: 'Processeur', detail: 'compteur, température' },
			{ id: 'network', name: 'Réseau', detail: 'Wi-Fi, débits' }
		]
	};
	const LAYOUT_LISTS = { normal: 'layoutNormal', game: 'layoutGame' };
	// [{ id, show }] per view; touched: the case screen shows the edited layout (and view)
	let layout = defaultLayout();
	let layoutTouched = false;

	function defaultLayout() {
		return {
			normal: BANDS.normal.map(band => ({ id: band.id, show: true })),
			game: BANDS.game.map(band => ({ id: band.id, show: true }))
		};
	}

	// As saved: known bands in its order, the ones it lacks last
	function showLayout(saved) {
		const fresh = defaultLayout();
		for (const view of Object.keys(BANDS)) {
			const list = (saved && Array.isArray(saved[view]) ? saved[view] : [])
				.filter(entry => BANDS[view].some(band => band.id === entry.id))
				.map(entry => ({ id: entry.id, show: entry.show !== false }));
			fresh[view].forEach(entry => {
				if (!list.some(e => e.id === entry.id)) {
					list.push(entry);
				}
			});
			layout[view] = list;
		}
		renderLayout();
	}

	function renderLayout() {
		for (const view of Object.keys(BANDS)) {
			const list = $(LAYOUT_LISTS[view]);
			list.textContent = '';
			layout[view].forEach((entry, index) => {
				const band = BANDS[view].find(b => b.id === entry.id);
				const row = document.createElement('div');
				row.className = 'band-row' + (entry.show ? '' : ' off');
				// Focusable: Alt+↑ / Alt+↓ move it without the mouse
				row.tabIndex = 0;
				row.title = 'Glisser pour déplacer';
				row.innerHTML = '<span class="band-grip" aria-hidden="true"></span><input type="checkbox">'
					+ '<span class="band-text"><span class="band-name"></span><span class="band-detail"></span></span>';
				const box = row.querySelector('input');
				box.checked = entry.show;
				box.title = entry.show ? 'Affiché (décocher pour masquer)' : 'Masqué (cocher pour afficher)';
				row.querySelector('.band-name').textContent = band.name;
				row.querySelector('.band-detail').textContent = band.detail;
				box.addEventListener('change', () => {
					entry.show = box.checked;
					changeLayout(view);
				});
				row.addEventListener('pointerdown', event => startRowDrag(event, row, (from, to) => moveBand(view, from, to)));
				row.addEventListener('keydown', event => {
					const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
					if (event.altKey && step && index + step >= 0 && index + step < layout[view].length) {
						event.preventDefault();
						moveBand(view, index, index + step);
						$(LAYOUT_LISTS[view]).children[index + step].focus();
					}
				});
				list.append(row);
			});
		}
	}

	function moveBand(view, from, to) {
		const list = layout[view];
		const [entry] = list.splice(from, 1);
		list.splice(to, 0, entry);
		changeLayout(view);
	}

	// Drag and drop: the row follows the pointer within its list, the others make room as its edge passes
	// theirs; the new order is kept (and shown on the case screen) on release. Positions are taken in the
	// list (offsetTop, .bands positioned) against its place on screen read each time, so a scroll during the
	// drag keeps the row under the pointer.
	function startRowDrag(event, row, onDrop) {
		if (event.button !== 0 || event.target.closest('input, button')) {
			return;
		}
		event.preventDefault();
		const list = row.parentElement;
		const rows = () => [...list.children];
		const from = rows().indexOf(row);
		// Where the row was grabbed, from its top edge
		const grab = event.clientY - row.getBoundingClientRect().top;
		let pointerY = event.clientY;
		row.classList.add('dragging');
		list.classList.add('dragging');

		const follow = () => {
			const top = Math.max(0, Math.min(list.clientHeight - row.offsetHeight, pointerY - grab - list.getBoundingClientRect().top));
			// The dragged row's leading edge against the neighbour's middle (whatever their heights, held
			// against an end of the list it reaches the last place, or the first)
			let next = row.nextElementSibling;
			while (next && top + row.offsetHeight >= next.offsetTop + next.offsetHeight / 2) {
				list.insertBefore(next, row);
				next = row.nextElementSibling;
			}
			let previous = row.previousElementSibling;
			while (previous && top <= previous.offsetTop + previous.offsetHeight / 2) {
				list.insertBefore(row, previous);
				previous = row.previousElementSibling;
			}
			row.style.transform = `translateY(${top - row.offsetTop}px)`;
		};
		const stop = followPointer(event.pointerId, (y) => {
			pointerY = y;
			follow();
		}, () => {
			row.classList.remove('dragging');
			list.classList.remove('dragging');
			row.style.transform = '';
			const to = rows().indexOf(row);
			if (to !== from) {
				onDrop(from, to);
			}
		});
		// Scroll events do not bubble: caught on the way down
		document.addEventListener('scroll', follow, true);
		stop.then(() => document.removeEventListener('scroll', follow, true));
	}

	// Follows one pointer over the whole window until it lifts: the dragged element moves in the DOM, which
	// would drop a pointer capture set on it. onMove(clientY); onEnd() once; resolves after onEnd. Held near
	// the top or bottom of the pages, it scrolls them (faster nearer the edge), so a row can reach a place out
	// of view; the scroll moves the row through the callers' scroll listener.
	const AUTO_SCROLL_EDGE = 70;
	const AUTO_SCROLL_MAX = 22;

	function followPointer(pointerId, onMove, onEnd) {
		const pages = document.querySelector('.pages');
		let pointerY = null;
		const scroll = () => {
			if (pointerY === null) {
				return;
			}
			const box = pages.getBoundingClientRect();
			const above = box.top + AUTO_SCROLL_EDGE - pointerY;
			const below = pointerY - (box.bottom - AUTO_SCROLL_EDGE);
			const depth = Math.max(above, below);
			if (depth > 0) {
				const step = Math.ceil(AUTO_SCROLL_MAX * Math.min(1, depth / AUTO_SCROLL_EDGE));
				pages.scrollTop += above > 0 ? -step : step;
			}
		};
		// A timer rather than animation frames: steady whatever the window's refresh
		const timer = setInterval(scroll, 16);
		return new Promise(resolve => {
			const move = (event) => {
				if (event.pointerId === pointerId) {
					pointerY = event.clientY;
					onMove(event.clientY);
				}
			};
			const end = (event) => {
				if (event.pointerId !== pointerId) {
					return;
				}
				clearInterval(timer);
				window.removeEventListener('pointermove', move);
				window.removeEventListener('pointerup', end);
				window.removeEventListener('pointercancel', end);
				onEnd();
				resolve();
			};
			window.addEventListener('pointermove', move);
			window.addEventListener('pointerup', end);
			window.addEventListener('pointercancel', end);
		});
	}

	function changeLayout(view) {
		renderLayout();
		previewLayout(view);
	}

	// The case screen follows, on the view being set (null: back to the usual view, the edited layout kept)
	function previewLayout(view) {
		layoutTouched = true;
		send({ type: 'previewLayout', layout, view });
	}

	$('layoutReset').addEventListener('click', () => {
		layout = defaultLayout();
		renderLayout();
		previewLayout(null);
	});

	const isDefaultLayout = () => Object.keys(BANDS).every(view =>
		layout[view].every((entry, index) => entry.show && entry.id === BANDS[view][index].id));

	function layoutSummary() {
		if (isDefaultLayout()) {
			return 'Disposition : <b>d\'origine</b>';
		}
		const hidden = Object.keys(BANDS).flatMap(view => layout[view].filter(entry => !entry.show)
			.map(entry => BANDS[view].find(b => b.id === entry.id).name + (view === 'game' ? ' (vue jeu)' : '')));
		return 'Disposition : <b>personnalisée</b>' + (hidden.length ? ', masqués : ' + escapeHtml(hidden.join(', ')) : '');
	}

	// ---------- Maison: Home Assistant page on the case screen ----------
	// The host checks the address and token (homeRead → homeCatalog: version, entities with their room).
	// What the page shows is the user's groups ({ name, columns: 1-3, tiles: [{ id, span: 1-3 }] }): created,
	// renamed, deleted and moved here; tiles move within a group or to another one by drag and drop. An entity
	// ticked in the list goes to the selected group (a first "Maison" group is made when there is none). The
	// token typed is only sent with the save (and the preview, to the host process); the saved one never comes
	// back to this page.
	const HOME_FILTERS = [
		['all', 'Tout', null],
		['picked', 'Cochées', null],
		['light', 'Lumières', ['light']],
		['switch', 'Prises', ['switch', 'input_boolean', 'fan']],
		['sensor', 'Capteurs', ['sensor', 'binary_sensor']],
		['climate', 'Chauffage', ['climate']],
		['cover', 'Volets', ['cover']],
		['scene', 'Scènes', ['scene', 'script']]
	];
	const HOME_KINDS = { light: 'lumière', switch: 'prise', input_boolean: 'interrupteur', fan: 'ventilateur', sensor: 'capteur', binary_sensor: 'détecteur', climate: 'chauffage', cover: 'volet', scene: 'scène', script: 'script' };
	const HOME_LIST_MAX = 300;
	const HOME_DEFAULT_GROUP = 'Maison';
	// adding: the list opened from a group ({ group: its index, null for a first "Maison" group; picked: ids })
	const homeSetup = { enabled: false, url: '', hasToken: false, groups: [], catalog: null, filter: 'all', touched: false, reading: false, adding: null, forget: false };
	const homeDomainOf = id => id.slice(0, id.indexOf('.'));
	const homeChosenIds = () => new Set(homeSetup.groups.flatMap(group => group.tiles.map(tile => tile.id)));
	// A separator sits among the groups: a height and an optional rule, no name, no tiles
	const isHomeSeparator = group => typeof group.separator === 'number';
	const HOME_SEPARATOR_DEFAULT = 40;

	function showHome(home) {
		homeSetup.enabled = Boolean(home && home.enabled);
		homeSetup.url = (home && home.url) || '';
		homeSetup.hasToken = Boolean(home && home.hasToken);
		homeSetup.forget = false;
		homeSetup.groups = ((home && home.groups) || []).map(group => (typeof group.separator === 'number'
			? { separator: group.separator, line: Boolean(group.line), tiles: [] }
			: {
				name: group.name || HOME_DEFAULT_GROUP,
				columns: group.columns || 3,
				tiles: (group.tiles || []).map(tile => ({ id: tile.id, span: tile.span || 1, icon: tile.icon || null }))
			}));
		$('homeEnabled').checked = homeSetup.enabled;
		$('homeUrl').value = homeSetup.url;
		$('homeToken').value = '';
		$('homeToken').placeholder = homeSetup.hasToken ? 'Enregistré (laisser vide pour le garder)' : 'Coller le jeton ici';
		renderHomeDisconnect();
		renderHomeFilters();
		renderHomeGroups();
	}

	function showHomeStatus(text, level) {
		const status = $('homeStatus');
		status.className = 'status' + (level ? ' ' + level : '');
		status.textContent = text;
	}

	// Connected (token saved or connection made): the address and "Se déconnecter" only; otherwise the form
	function renderHomeDisconnect() {
		const linked = homeSetup.hasToken || Boolean(homeSetup.catalog);
		$('homeLinked').hidden = !linked;
		$('homeConnectForm').hidden = linked;
		$('homeTokenHint').hidden = linked;
		$('homeLinkedUrl').textContent = $('homeUrl').value.trim();
		const button = $('homeDisconnect');
		button.classList.remove('confirm');
		button.textContent = 'Se déconnecter';
	}

	// Second click: the token is forgotten (deleted on Save), the case screen stops following Home Assistant at once.
	// Address and groups stay, for a new token.
	let homeDisconnectTimer = 0;

	function disconnectHome() {
		const button = $('homeDisconnect');
		if (!button.classList.contains('confirm')) {
			button.classList.add('confirm');
			button.textContent = 'Confirmer ?';
			clearTimeout(homeDisconnectTimer);
			homeDisconnectTimer = setTimeout(renderHomeDisconnect, 3000);
			return;
		}
		clearTimeout(homeDisconnectTimer);
		homeSetup.forget = true;
		homeSetup.hasToken = false;
		homeSetup.catalog = null;
		$('homeToken').value = '';
		$('homeToken').placeholder = 'Coller le jeton ici';
		renderHomeDisconnect();
		showHomeStatus('Déconnecté de Home Assistant : le jeton sera effacé à l’enregistrement. L’adresse et les groupes sont gardés.', 'warn');
		changeHome();
	}

	function readHomeCatalog() {
		const url = $('homeUrl').value.trim();
		if (!url) {
			showHomeStatus('Indiquez l’adresse de Home Assistant, par exemple http://homeassistant.local:8123.', 'warn');
			return;
		}
		homeSetup.reading = true;
		$('homeConnect').disabled = true;
		showHomeStatus('Connexion à Home Assistant…', 'warn');
		send({ type: 'homeRead', url, token: $('homeToken').value.trim(), forget: homeSetup.forget });
		if (!host) {
			setTimeout(() => onHomeCatalog(designHomeCatalog()), 600);
		}
	}

	function onHomeCatalog(message) {
		homeSetup.reading = false;
		$('homeConnect').disabled = false;
		if (!message.ok) {
			const errors = {
				unauthorized: homeSetup.hasToken && !$('homeToken').value.trim()
					? 'Jeton enregistré refusé par Home Assistant : « Se déconnecter » puis collez un nouveau jeton.'
					: 'Jeton refusé par Home Assistant : vérifiez-le ou créez-en un nouveau.',
				unreachable: 'Home Assistant injoignable à cette adresse (adresse, port, Home Assistant lancé ?).',
				address: 'Adresse invalide : elle commence par http:// ou https://.',
				token: 'Collez un jeton d’accès longue durée (profil Home Assistant › Sécurité).'
			};
			showHomeStatus(errors[message.error] || 'Connexion impossible.', 'bad');
			return;
		}
		homeSetup.catalog = message.entities || [];
		renderHomeDisconnect();
		showHomeStatus('Connecté à Home Assistant ' + (message.version || '') + ' · ' + homeSetup.catalog.length + ' entités utilisables, ' + (message.areas || 0) + ' pièces.', '');
		// Names shown in the groups; the list, when it waited for them
		renderHomeGroups();
		if (homeSetup.adding) {
			renderHomeEntities();
		}
	}

	function renderHomeFilters() {
		const bar = $('homeFilters');
		bar.textContent = '';
		for (const [key, label] of HOME_FILTERS) {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = label;
			button.classList.toggle('on', homeSetup.filter === key);
			button.addEventListener('click', () => {
				homeSetup.filter = key;
				renderHomeFilters();
				renderHomeEntities();
			});
			bar.append(button);
		}
	}

	function homeName(id) {
		const known = homeSetup.catalog && homeSetup.catalog.find(e => e.id === id);
		return known ? known.name : id;
	}

	function renderHomeEntities() {
		const list = $('homeEntities');
		list.textContent = '';
		const adding = homeSetup.adding;
		if (!adding) {
			return;
		}
		if (!homeSetup.catalog) {
			const wait = document.createElement('div');
			wait.className = 'home-more';
			wait.textContent = homeSetup.reading
				? 'Connexion à Home Assistant…'
				: 'Indiquez l\u2019adresse et le jeton de Home Assistant, puis « Se connecter ».';
			list.append(wait);
			return;
		}
		const query = $('homeSearch').value.trim().toLowerCase();
		const [, , domains] = HOME_FILTERS.find(([key]) => key === homeSetup.filter) || HOME_FILTERS[0];
		// Where each entity already shown sits
		const placed = new Map();
		homeSetup.groups.forEach(group => group.tiles.forEach(tile => placed.set(tile.id, group.name)));
		const matches = homeSetup.catalog.filter(entity =>
			(homeSetup.filter !== 'picked' || adding.picked.has(entity.id))
			&& (!domains || domains.includes(entity.domain))
			&& (!query || [entity.name, entity.id, entity.areaName || ''].some(text => text.toLowerCase().includes(query))));
		for (const entity of matches.slice(0, HOME_LIST_MAX)) {
			const row = document.createElement('label');
			row.className = 'home-entity';
			row.innerHTML = '<input type="checkbox"><span class="n"><b></b><small></small></span><span class="state"></span>';
			const box = row.querySelector('input');
			const where = placed.get(entity.id);
			row.querySelector('b').textContent = entity.name;
			row.querySelector('small').textContent = where !== undefined
				? 'déjà dans « ' + where + ' »'
				: entity.id + (entity.areaName ? ' · ' + entity.areaName : '');
			row.querySelector('.state').textContent = entity.state + (entity.unit ? ' ' + entity.unit : '');
			if (where !== undefined) {
				// On the page once only: moved between groups by drag and drop, not added again
				box.checked = true;
				box.disabled = true;
				row.classList.add('placed');
			} else {
				box.checked = adding.picked.has(entity.id);
				box.addEventListener('change', () => {
					if (box.checked) {
						adding.picked.add(entity.id);
					} else {
						adding.picked.delete(entity.id);
					}
					renderHomeAddCount();
				});
			}
			list.append(row);
		}
		if (matches.length > HOME_LIST_MAX || !matches.length) {
			const more = document.createElement('div');
			more.className = 'home-more';
			more.textContent = matches.length ? (matches.length - HOME_LIST_MAX) + ' autres : affinez la recherche.' : 'Aucune entité ne correspond.';
			list.append(more);
		}
	}

	// The list of entities opened from a group (null: no group yet, a "Maison" one is made on confirmation)
	function openHomeAdd(groupIndex) {
		const group = groupIndex === null ? null : homeSetup.groups[groupIndex];
		homeSetup.adding = { group: groupIndex, picked: new Set() };
		$('homeAddTitle').textContent = 'Ajouter à « ' + (group ? group.name : HOME_DEFAULT_GROUP) + ' »';
		$('homeSearch').value = '';
		homeSetup.filter = 'all';
		renderHomeFilters();
		renderHomeEntities();
		renderHomeAddCount();
		$('homeAddPicker').hidden = false;
		$('homeSearch').focus();
		// Not read yet: read now (address and token saved, or typed)
		if (!homeSetup.catalog && !homeSetup.reading && $('homeUrl').value.trim() && (homeSetup.hasToken || $('homeToken').value.trim())) {
			readHomeCatalog();
			renderHomeEntities();
		}
	}

	function renderHomeAddCount() {
		const count = homeSetup.adding ? homeSetup.adding.picked.size : 0;
		$('homeAddCount').textContent = count ? count + ' entité' + (count > 1 ? 's' : '') + ' cochée' + (count > 1 ? 's' : '') : 'Cochez une ou plusieurs entités';
		$('homeAddConfirm').disabled = count === 0;
		$('homeAddConfirm').textContent = count > 1 ? 'Ajouter les ' + count : 'Ajouter';
	}

	function closeHomeAdd() {
		homeSetup.adding = null;
		$('homeAddPicker').hidden = true;
	}

	// The entities ticked join the group, in the list's order
	function confirmHomeAdd() {
		const adding = homeSetup.adding;
		if (!adding || !adding.picked.size) {
			return;
		}
		let group = adding.group === null ? null : homeSetup.groups[adding.group];
		if (!group || isHomeSeparator(group)) {
			group = { name: HOME_DEFAULT_GROUP, columns: 3, tiles: [] };
			homeSetup.groups.push(group);
		}
		const catalog = homeSetup.catalog || [];
		for (const entity of catalog.filter(e => adding.picked.has(e.id))) {
			// Heating reads best two columns wide (- / + beside the reading)
			group.tiles.push({ id: entity.id, span: entity.domain === 'climate' ? Math.min(2, group.columns) : 1 });
		}
		closeHomeAdd();
		changeHome(false);
	}

	$('homeAddConfirm').addEventListener('click', confirmHomeAdd);
	$('homeAddCancel').addEventListener('click', closeHomeAdd);
	$('homeAddClose').addEventListener('click', closeHomeAdd);
	$('homeAddPicker').addEventListener('click', event => event.target === $('homeAddPicker') && closeHomeAdd());
	document.addEventListener('keydown', event => event.key === 'Escape' && !$('homeAddPicker').hidden && closeHomeAdd());

	// "1 2 3" choice: the value, the highest allowed, what to do with a new one
	function homeSegments(parent, label, value, max, onPick) {
		const box = document.createElement('span');
		box.className = 'home-seg';
		box.title = label;
		const caption = document.createElement('small');
		caption.textContent = label;
		box.append(caption);
		for (let n = 1; n <= 3; n++) {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = n;
			button.disabled = n > max;
			button.classList.toggle('on', n === value);
			button.addEventListener('click', () => onPick(n));
			box.append(button);
		}
		parent.append(box);
	}

	function renderHomeGroups() {
		const box = $('homeChosen');
		box.textContent = '';
		const groups = document.createElement('div');
		groups.className = 'home-groups';
		homeSetup.groups.forEach((group, index) => groups.append(isHomeSeparator(group) ? homeSeparatorCard(group, index) : homeGroupCard(group, index)));
		box.append(groups);
		// No group yet: the first entities make a "Maison" group
		if (!homeSetup.groups.some(group => !isHomeSeparator(group))) {
			const first = document.createElement('button');
			first.type = 'button';
			first.className = 'ghost home-first-add';
			first.textContent = '+ Ajouter des éléments';
			first.addEventListener('click', () => openHomeAdd(null));
			box.append(first);
		}
		const actions = document.createElement('div');
		actions.className = 'home-add-row';
		const add = document.createElement('button');
		add.type = 'button';
		add.className = 'ghost';
		add.textContent = '+ Nouveau groupe';
		add.addEventListener('click', () => {
			const count = homeSetup.groups.filter(group => !isHomeSeparator(group)).length;
			homeSetup.groups.push({ name: 'Groupe ' + (count + 1), columns: 3, tiles: [] });
			changeHome();
			// Named at once
			const inputs = $('homeChosen').querySelectorAll('.home-group-name');
			inputs[inputs.length - 1].select();
		});
		const separator = document.createElement('button');
		separator.type = 'button';
		separator.className = 'ghost';
		separator.textContent = '+ Séparateur';
		separator.addEventListener('click', () => {
			homeSetup.groups.push({ separator: HOME_SEPARATOR_DEFAULT, line: false, tiles: [] });
			changeHome();
		});
		actions.append(add, separator);
		box.append(actions);
	}

	// A group or separator moved by its header
	function moveHomeEntry(from, to) {
		const [moved] = homeSetup.groups.splice(from, 1);
		homeSetup.groups.splice(to, 0, moved);
		changeHome();
	}

	// Separator: its height in pixels and whether a rule crosses it; moved and deleted like a group
	function homeSeparatorCard(group, index) {
		const card = document.createElement('div');
		card.className = 'home-group separator';
		const head = document.createElement('div');
		head.className = 'home-group-head';
		head.title = 'Glisser pour déplacer le séparateur';
		head.innerHTML = '<span class="band-grip" aria-hidden="true"></span><span class="home-separator-label">Séparateur</span>';
		const height = document.createElement('label');
		height.className = 'home-separator-height';
		height.innerHTML = '<small>hauteur</small><input type="number" min="8" max="600" step="4"><em>px</em>';
		const input = height.querySelector('input');
		input.value = group.separator;
		input.addEventListener('change', () => {
			group.separator = Math.max(8, Math.min(600, Math.round(Number(input.value) || HOME_SEPARATOR_DEFAULT)));
			input.value = group.separator;
			previewHome(model.step === HOME_STEP);
		});
		const line = document.createElement('label');
		line.className = 'home-separator-line';
		line.innerHTML = '<input type="checkbox"><small>trait</small>';
		const box = line.querySelector('input');
		box.checked = group.line;
		box.addEventListener('change', () => {
			group.line = box.checked;
			previewHome(model.step === HOME_STEP);
		});
		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = 'home-remove';
		remove.textContent = '✕';
		remove.title = 'Supprimer le séparateur';
		remove.addEventListener('click', () => {
			homeSetup.groups.splice(index, 1);
			changeHome();
		});
		head.append(height, line, remove);
		head.addEventListener('pointerdown', event => startRowDrag(event, card, moveHomeEntry));
		card.append(head);
		return card;
	}

	function homeGroupCard(group, index) {
		const card = document.createElement('div');
		card.className = 'home-group';
		const head = document.createElement('div');
		head.className = 'home-group-head';
		head.title = 'Glisser pour déplacer le groupe';
		head.innerHTML = '<span class="band-grip" aria-hidden="true"></span>';
		const name = document.createElement('input');
		name.className = 'home-group-name';
		name.value = group.name;
		name.maxLength = 40;
		name.spellcheck = false;
		name.addEventListener('input', () => {
			group.name = name.value;
			previewHome(model.step === HOME_STEP);
		});
		name.addEventListener('change', () => {
			group.name = name.value.trim() || HOME_DEFAULT_GROUP;
			name.value = group.name;
			previewHome(model.step === HOME_STEP);
		});
		head.append(name);
		homeSegments(head, 'par ligne', group.columns, 3, n => {
			group.columns = n;
			group.tiles.forEach(tile => {
				tile.span = Math.min(tile.span, n);
			});
			changeHome();
		});
		// Deleted on a second click, with its tiles
		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = 'home-remove';
		remove.textContent = '✕';
		remove.title = 'Supprimer le groupe';
		remove.addEventListener('click', () => {
			if (!remove.classList.contains('confirm') && group.tiles.length) {
				remove.classList.add('confirm');
				remove.textContent = 'Supprimer ?';
				setTimeout(() => {
					remove.classList.remove('confirm');
					remove.textContent = '✕';
				}, 3000);
				return;
			}
			homeSetup.groups.splice(index, 1);
			changeHome();
		});
		head.append(remove);
		head.addEventListener('pointerdown', event => startRowDrag(event, card, moveHomeEntry));
		card.append(head);
		const items = document.createElement('div');
		items.className = 'home-group-items';
		// Read back after a tile drag (separators have no list: the index says which group it is)
		items.dataset.group = index;
		group.tiles.forEach(tile => items.append(homeTileRow(group, tile)));
		card.append(items);
		// The list of Home Assistant's entities, to tick some for this group
		const add = document.createElement('button');
		add.type = 'button';
		add.className = 'home-group-add';
		add.textContent = '+ Ajouter';
		add.addEventListener('click', () => openHomeAdd(index));
		card.append(add);
		return card;
	}

	function homeTileRow(group, tile) {
		const domain = homeDomainOf(tile.id);
		const row = document.createElement('div');
		row.className = 'band-row';
		row.dataset.id = tile.id;
		row.title = 'Glisser pour déplacer, dans ce groupe ou vers un autre';
		row.innerHTML = '<span class="band-grip" aria-hidden="true"></span><span class="band-text"><span class="band-name"><span></span><small></small></span></span>';
		row.querySelector('.band-name span').textContent = homeName(tile.id);
		row.querySelector('.band-name small').textContent = HOME_KINDS[domain] || domain;
		// Its icon: the one chosen, or "auto" (from its kind and state on the case screen)
		const iconButton = document.createElement('button');
		iconButton.type = 'button';
		iconButton.className = 'home-icon-button' + (tile.icon ? ' chosen' : '');
		iconButton.title = 'Choisir l\u2019icône';
		if (tile.icon && (window.HOME_ICONS || {})[tile.icon]) {
			iconButton.innerHTML = '<svg viewBox="0 0 24 24">' + window.HOME_ICONS[tile.icon] + '</svg>';
		} else {
			iconButton.textContent = 'auto';
		}
		iconButton.addEventListener('click', () => openHomeIconPicker(tile));
		row.insertBefore(iconButton, row.querySelector('.band-text'));
		homeSegments(row, 'largeur', tile.span, group.columns, n => {
			tile.span = n;
			changeHome();
		});
		const remove = document.createElement('button');
		remove.type = 'button';
		remove.className = 'home-remove';
		remove.textContent = '✕';
		remove.title = 'Retirer';
		remove.addEventListener('click', () => {
			group.tiles = group.tiles.filter(t => t !== tile);
			changeHome();
		});
		row.append(remove);
		row.addEventListener('pointerdown', event => startTileDrag(event, row));
		return row;
	}

	// A tile dragged anywhere among the groups: it goes into the group under the pointer (the nearest one),
	// before the first tile whose middle is below its own; the groups are read back from the page on release
	function startTileDrag(event, row) {
		if (event.button !== 0 || event.target.closest('input, button')) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		const lists = () => [...$('homeChosen').querySelectorAll('.home-group-items')];
		const grab = event.clientY - row.getBoundingClientRect().top;
		let pointerY = event.clientY;
		row.classList.add('dragging');
		const follow = () => {
			row.style.transform = '';
			const middle = pointerY - grab + row.offsetHeight / 2;
			let target = null;
			let best = Infinity;
			for (const list of lists()) {
				const box = list.getBoundingClientRect();
				const distance = middle < box.top ? box.top - middle : middle > box.bottom ? middle - box.bottom : 0;
				if (distance < best) {
					best = distance;
					target = list;
				}
			}
			const before = [...target.children].find(other => other !== row && middle < other.getBoundingClientRect().top + other.offsetHeight / 2) || null;
			if (row.parentElement !== target || row.nextElementSibling !== before) {
				target.insertBefore(row, before);
			}
			row.style.transform = `translateY(${pointerY - grab - row.getBoundingClientRect().top}px)`;
		};
		const stop = followPointer(event.pointerId, y => {
			pointerY = y;
			follow();
		}, () => {
			row.classList.remove('dragging');
			row.style.transform = '';
			const tiles = new Map(homeSetup.groups.flatMap(group => group.tiles).map(tile => [tile.id, tile]));
			lists().forEach(list => {
				const group = homeSetup.groups[Number(list.dataset.group)];
				group.tiles = [...list.children].map(child => tiles.get(child.dataset.id)).filter(Boolean);
				group.tiles.forEach(tile => {
					tile.span = Math.min(tile.span, group.columns);
				});
			});
			changeHome();
		});
		document.addEventListener('scroll', follow, true);
		stop.then(() => document.removeEventListener('scroll', follow, true));
	}

	function readHome() {
		return {
			enabled: $('homeEnabled').checked,
			url: $('homeUrl').value.trim(),
			groups: homeSetup.groups.map(group => (isHomeSeparator(group)
				? { separator: group.separator, line: group.line }
				: { name: group.name.trim() || HOME_DEFAULT_GROUP, columns: group.columns, tiles: group.tiles.map(tile => ({ id: tile.id, span: tile.span, icon: tile.icon || null })) }))
		};
	}

	function changeHome(refreshList = true) {
		renderHomeGroups();
		if (refreshList) {
			renderHomeEntities();
		}
		previewHome(model.step === HOME_STEP);
	}

	// The case screen follows, on the Maison page while the step is open (focus)
	function previewHome(focus) {
		homeSetup.touched = true;
		send({ type: 'previewHome', home: readHome(), token: $('homeToken').value.trim(), forget: homeSetup.forget, focus });
	}

	// Icon picker: the families of js/home-icons.js, "Automatique" for none
	let homeIconTile = null;

	function openHomeIconPicker(tile) {
		homeIconTile = tile;
		$('homeIconTitle').textContent = 'Icône · ' + homeName(tile.id);
		const box = $('homeIconGroups');
		box.textContent = '';
		for (const group of window.HOME_ICON_GROUPS || []) {
			const title = document.createElement('div');
			title.className = 'home-icon-family';
			title.textContent = group.label;
			box.append(title);
			const grid = document.createElement('div');
			grid.className = 'home-icon-grid';
			for (const name of group.icons) {
				const button = document.createElement('button');
				button.type = 'button';
				button.title = name;
				button.classList.toggle('on', tile.icon === name);
				button.innerHTML = '<svg viewBox="0 0 24 24">' + window.HOME_ICONS[name] + '</svg>';
				button.addEventListener('click', () => pickHomeIcon(name));
				grid.append(button);
			}
			box.append(grid);
		}
		$('homeIconAuto').classList.toggle('on', !tile.icon);
		$('homeIconPicker').hidden = false;
	}

	function pickHomeIcon(name) {
		if (homeIconTile) {
			homeIconTile.icon = name;
		}
		closeHomeIconPicker();
		changeHome(false);
	}

	function closeHomeIconPicker() {
		$('homeIconPicker').hidden = true;
		homeIconTile = null;
	}

	$('homeIconAuto').addEventListener('click', () => pickHomeIcon(null));
	$('homeIconClose').addEventListener('click', closeHomeIconPicker);
	$('homeIconPicker').addEventListener('click', event => event.target === $('homeIconPicker') && closeHomeIconPicker());
	document.addEventListener('keydown', event => event.key === 'Escape' && !$('homeIconPicker').hidden && closeHomeIconPicker());

	$('homeConnect').addEventListener('click', readHomeCatalog);
	$('homeDisconnect').addEventListener('click', disconnectHome);
	$('homeToken').addEventListener('keydown', event => event.key === 'Enter' && readHomeCatalog());
	$('homeUrl').addEventListener('keydown', event => event.key === 'Enter' && readHomeCatalog());
	$('homeSearch').addEventListener('input', renderHomeEntities);
	$('homeEnabled').addEventListener('change', () => previewHome(true));

	function homeSummary() {
		const home = readHome();
		const count = homeChosenIds().size;
		if (!home.enabled) {
			return ['ok', 'Maison : <b>page non affichée</b>'];
		}
		if (!home.url || (!homeSetup.hasToken && !$('homeToken').value.trim())) {
			return ['warn', 'Maison : <b>connexion incomplète</b>, la page ne s’affichera pas'];
		}
		const groups = homeSetup.groups.filter(group => !isHomeSeparator(group)).length;
		return [count ? 'ok' : 'warn', 'Maison : <b>' + count + ' entité' + (count > 1 ? 's' : '') + '</b> en ' + groups + ' groupe' + (groups > 1 ? 's' : '') + ', ' + escapeHtml(home.url)];
	}

	// Design mode: a small house, as homeCatalog would bring it
	function designHomeCatalog() {
		const rows = [
			['scene.cinema', 'Cinéma', null, null, 'scening'], ['scene.nuit', 'Nuit', null, null, ''], ['script.reveil', 'Réveil', null, null, 'off'],
			['light.salon_plafonnier', 'Plafonnier', 'salon', 'Salon', 'on'], ['light.salon_lampe', 'Lampe d’appoint', 'salon', 'Salon', 'off'],
			['switch.prise_tv', 'Prise TV', 'salon', 'Salon', 'on'], ['sensor.prise_tv_power', 'Prise TV · puissance', 'salon', 'Salon', '85', 'W'],
			['cover.volet_salon', 'Volet salon', 'salon', 'Salon', 'open'], ['climate.salon', 'Thermostat', 'salon', 'Salon', 'heat'],
			['sensor.salon_humidite', 'Humidité salon', 'salon', 'Salon', '52', '%'], ['light.chambre_chevet', 'Lampe chevet', 'chambre', 'Chambre', 'off'],
			['binary_sensor.fenetre_chambre', 'Fenêtre', 'chambre', 'Chambre', 'on'], ['light.bureau', 'Lumière bureau', 'bureau', 'Bureau', 'on']
		];
		return {
			ok: true,
			version: '2026.11',
			areas: 3,
			entities: rows.map(([id, name, area, areaName, state, unit]) => ({ id, name, domain: homeDomainOf(id), area, areaName, state, unit: unit || null }))
		};
	}

	// ---------- Game view ----------

	// The delay set by hand in appsettings.json may be none of the listed ones: it is added to the list
	function showGameView(gameView) {
		const select = $('gameAutoDelay');
		const seconds = String(gameView.autoNormalDelaySec);
		if (![...select.options].some(option => option.value === seconds)) {
			const option = new Option(seconds + ' secondes', seconds);
			const after = [...select.options].find(o => Number(o.value) > Number(seconds));
			select.add(option, after || null);
		}
		select.value = seconds;
		$('gameAutoGame').checked = gameView.autoGame !== false;
		$('gameAutoNormal').checked = Boolean(gameView.autoNormal);
		$('gameTransition').value = gameView.transition || 'morph';
		extraGames = (gameView.extraGames || []).map(game => ({ exe: game.exe, name: game.name || '' }));
		renderExtraGames();
		updateAutoControls();
	}

	// Games added by hand ({ exe, name }) and the applications open now, to pick one from
	let extraGames = [];
	let openProcesses = [];
	const sameExe = (a, b) => a.toLowerCase() === b.toLowerCase();

	function renderExtraGames() {
		const list = $('extraGames');
		list.textContent = '';
		extraGames.forEach((game, index) => {
			const row = document.createElement('div');
			row.className = 'game-row';
			row.innerHTML = '<span class="game-name"></span><span class="game-exe"></span><button type="button" class="link">Retirer</button>';
			row.querySelector('.game-name').textContent = game.name || game.exe;
			row.querySelector('.game-exe').textContent = game.exe;
			row.querySelector('button').addEventListener('click', () => {
				extraGames.splice(index, 1);
				renderExtraGames();
			});
			list.append(row);
		});
		renderProcessPick();
	}

	function renderProcessPick() {
		const select = $('processPick');
		const choices = openProcesses.filter(p => !extraGames.some(g => sameExe(g.exe, p.exe)));
		select.textContent = '';
		select.add(new Option(choices.length ? 'Choisir une application ouverte…' : 'Aucune autre application ouverte', ''));
		choices.forEach(p => select.add(new Option(p.name + ' · ' + p.exe, p.exe)));
	}

	$('processAdd').addEventListener('click', () => {
		const picked = openProcesses.find(p => sameExe(p.exe, $('processPick').value));
		if (picked) {
			extraGames.push({ exe: picked.exe, name: picked.name });
			renderExtraGames();
		}
	});
	$('processRefresh').addEventListener('click', () => send({ type: 'listProcesses' }));

	// The automatic return only means something when the game view comes by itself
	function updateAutoControls() {
		const auto = $('gameAutoGame').checked;
		$('gameAutoNormal').disabled = !auto;
		$('gameAutoDelay').disabled = !auto || !$('gameAutoNormal').checked;
	}
	$('gameAutoGame').addEventListener('change', updateAutoControls);
	$('gameAutoNormal').addEventListener('change', updateAutoControls);

	// ---------- Shortcuts: the user's own dock actions ----------
	// [{ id, name, kind: url | script, target }]; the id stays when the action is edited, so dock buttons
	// bound to it follow
	let customActions = [];
	const newActionId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

	function renderCustomActions() {
		const list = $('customActions');
		list.textContent = '';
		if (!customActions.length) {
			const empty = document.createElement('p');
			empty.className = 'hint';
			empty.textContent = 'Aucune action pour l\u2019instant.';
			list.append(empty);
			return;
		}
		customActions.forEach((action, index) => {
			const row = document.createElement('div');
			row.className = 'custom-action';
			const kind = document.createElement('span');
			kind.className = 'custom-action-kind';
			kind.textContent = action.kind === 'url' ? 'Web' : 'Script';
			const name = document.createElement('input');
			name.maxLength = 40;
			name.placeholder = 'Nom affiché';
			name.value = action.name;
			name.addEventListener('input', () => {
				action.name = name.value;
			});
			const target = document.createElement('div');
			target.className = 'custom-action-target';
			if (action.kind === 'url') {
				const url = document.createElement('input');
				url.type = 'url';
				url.placeholder = 'https://…';
				url.value = action.target;
				url.addEventListener('input', () => {
					action.target = url.value;
				});
				target.append(url);
			} else {
				const path = document.createElement('span');
				path.textContent = action.target || 'Aucun fichier choisi';
				path.title = action.target;
				const pick = document.createElement('button');
				pick.type = 'button';
				pick.className = 'ghost';
				pick.textContent = 'Choisir…';
				pick.addEventListener('click', () => send({ type: 'pickScript', id: action.id }));
				target.append(path, pick);
			}
			const remove = document.createElement('button');
			remove.type = 'button';
			remove.className = 'link';
			remove.textContent = 'Retirer';
			remove.addEventListener('click', () => {
				customActions.splice(index, 1);
				renderCustomActions();
			});
			row.append(kind, name, target, remove);
			list.append(row);
		});
	}

	function addCustomAction(kind) {
		const action = { id: newActionId(), name: '', kind, target: kind === 'url' ? 'https://' : '' };
		customActions.push(action);
		renderCustomActions();
		const rows = $('customActions').querySelectorAll('.custom-action input');
		const last = $('customActions').lastElementChild;
		if (last) {
			last.querySelector('input').focus();
		}
		if (kind === 'script') {
			send({ type: 'pickScript', id: action.id });
		}
	}

	// A script chosen in Windows' file dialog; its file name becomes the name when there is none yet
	function onPickedScript(message) {
		const action = customActions.find(a => a.id === message.id);
		if (action && message.path) {
			action.target = message.path;
			if (!action.name.trim()) {
				action.name = message.path.split('\\').pop().replace(/\.ps1$/i, '');
			}
			renderCustomActions();
		}
	}

	$('addUrl').addEventListener('click', () => addCustomAction('url'));
	$('addScript').addEventListener('click', () => addCustomAction('script'));

	// ---------- Appearance: theme ----------
	// The world shown: its picture for the card (y: the band shown, on the volcano and on the dunes), what it
	// brings besides its colours
	const THEME_CARDS = {
		sith: { picture: 'assets/background.jpg', y: '40%', detail: 'Volcan et braises' },
		jedi: { picture: 'assets/background-jedi.jpg', y: '52%', detail: 'Désert et sable' },
		coruscant: { picture: 'assets/background-coruscant.jpg', y: '38%', detail: 'Ville de nuit' },
		dagobah: { picture: 'assets/background-dagobah.jpg', y: '45%', detail: 'Marais sous la lune' }
	};
	let themes = [{ id: 'sith', name: 'Mustafar · volcan' }, { id: 'jedi', name: 'Tatooine · désert' }, { id: 'coruscant', name: 'Coruscant · ville' }, { id: 'dagobah', name: 'Dagobah · marais' }];

	function renderThemes() {
		const container = $('themeList');
		container.textContent = '';
		for (const theme of themes) {
			const card = THEME_CARDS[theme.id] || {};
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'theme-card' + (theme.id === palettes.theme ? ' selected' : '');
			button.setAttribute('role', 'radio');
			button.setAttribute('aria-checked', String(theme.id === palettes.theme));
			// Absolute: a relative url() inside a custom property resolves against the stylesheet using it
			button.style.setProperty('--picture', 'url("' + new URL(card.picture, location.href).href + '")');
			button.style.setProperty('--picture-y', card.y || '50%');
			// The world's name alone ("Mustafar · volcan" → "Mustafar"): the line below already describes it
			const name = document.createElement('strong');
			name.textContent = theme.name.split(' · ')[0];
			const detail = document.createElement('span');
			detail.textContent = card.detail || '';
			button.append(name, detail);
			button.addEventListener('click', () => {
				palettes.theme = theme.id;
				// A theme comes with its own colour; another one may be chosen after it
				palettes.choice = palettes.themePalettes[theme.id] || palettes.choice;
				renderThemes();
				renderPalettes();
				previewChange();
			});
			container.append(button);
		}
	}

	// ---------- Appearance: palette ----------
	// list: [{ id, name, color }] from the host; choice: one of them; themePalettes: the one each theme sets
	const palettes = { list: [], choice: 'red', theme: 'sith', themePalettes: { sith: 'red', jedi: 'blue', coruscant: 'violet', dagobah: 'green' } };

	function renderPalettes() {
		const container = $('paletteList');
		container.textContent = '';
		for (const entry of palettes.list) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'palette' + (entry.id === palettes.choice ? ' selected' : '');
			button.setAttribute('role', 'radio');
			button.setAttribute('aria-checked', String(entry.id === palettes.choice));
			const dot = document.createElement('span');
			dot.className = 'palette-dot';
			dot.style.setProperty('--dot', entry.color);
			const name = document.createElement('span');
			name.textContent = entry.name;
			button.append(dot, name);
			button.addEventListener('click', () => {
				palettes.choice = entry.id;
				renderPalettes();
				previewChange();
			});
			container.append(button);
		}
	}

	function showPalettes(state) {
		palettes.list = state.palettes || palettes.list;
		palettes.choice = state.palette || palettes.choice;
		palettes.theme = state.theme || palettes.theme;
		palettes.themePalettes = state.themePalettes || palettes.themePalettes;
		themes = state.themes || themes;
		renderThemes();
		renderPalettes();
	}

	/** Name of the colour chosen, for the summary. */
	function paletteSummary() {
		const chosen = palettes.list.find(p => p.id === palettes.choice);
		return chosen ? chosen.name : palettes.choice;
	}

	// ---------- Appearance: custom background ----------
	// Two states: a picture being cropped (source: its copy in the data folder, rendered at the next save then
	// deleted) or the saved rendering alone (source null), shown as is, without a frame: re-cropping means
	// choosing the picture again. A video is always being cropped: kept as chosen, its frame stays editable.
	// pictureUrl: what the stage shows; natural: its upright size once loaded; frame: the area kept, in pixels
	// of that picture, always at the screen's ratio
	const background = {
		enabled: false,
		source: null,
		video: false,
		pictureUrl: null,
		natural: null,
		frame: null,
		shade: 0.4,
		maxShade: 0.8,
		screen: { width: 682, height: 2560 }
	};
	// Smallest frame: a tenth of the largest one, enough to zoom far into a photo
	const MIN_FRAME_SHARE = 0.1;
	const WHEEL_STEP = 1.08;
	// Screen pixels per picture pixel beyond which the result looks blurry on the case
	const SOFT_UPSCALE = 1.5;
	// Picture pixels to stage pixels, from the last layout
	let cropScale = 1;
	let cropDrag = null;
	// Live result on the case screen, at most every PREVIEW_INTERVAL ms, once the user has changed something
	// (opening the settings alone leaves the screen as it is)
	const PREVIEW_INTERVAL = 40;
	let previewLive = false;
	let previewTimer = 0;
	let previewSentAt = 0;

	function sendPreview() {
		if (!previewLive || previewTimer) {
			return;
		}
		previewTimer = setTimeout(() => {
			previewTimer = 0;
			previewSentAt = performance.now();
			// Without a picture being cropped, the host shows the saved rendering
			send({ type: 'previewAppearance', theme: palettes.theme, palette: palettes.choice, background: readBackground() });
		}, Math.max(0, PREVIEW_INTERVAL - (performance.now() - previewSentAt)));
	}

	/** A change made by the user: from now on the case screen follows the editor. */
	function previewChange() {
		previewLive = true;
		sendPreview();
	}

	const screenRatio = () => background.screen.width / background.screen.height;
	const largestFrameHeight = () => Math.min(background.natural.height, background.natural.width / screenRatio());
	const clampHeight = height => Math.max(largestFrameHeight() * MIN_FRAME_SHARE, Math.min(height, largestFrameHeight()));

	/** Keeps the frame at the screen's ratio, inside the picture. */
	function clampFrame(frame) {
		const height = clampHeight(frame.height);
		const width = height * screenRatio();
		return {
			x: Math.max(0, Math.min(background.natural.width - width, frame.x)),
			y: Math.max(0, Math.min(background.natural.height - height, frame.y)),
			width,
			height
		};
	}

	/** The largest frame, centred: a new picture starts there; the saved rendering is exactly that frame. */
	function largestFrame() {
		const natural = background.natural;
		const height = largestFrameHeight();
		const width = height * screenRatio();
		return { x: (natural.width - width) / 2, y: (natural.height - height) / 2, width, height };
	}

	/** A corner dragged: the opposite one stays, the frame follows the pointer on the axis that asks for more. */
	function resizeFrame(start, corner, pointer) {
		const natural = background.natural;
		const right = corner.includes('e');
		const bottom = corner.includes('s');
		const anchorX = right ? start.x : start.x + start.width;
		const anchorY = bottom ? start.y : start.y + start.height;
		const roomX = right ? natural.width - anchorX : anchorX;
		const roomY = bottom ? natural.height - anchorY : anchorY;
		const wantedX = right ? pointer.x - anchorX : anchorX - pointer.x;
		const wantedY = bottom ? pointer.y - anchorY : anchorY - pointer.y;
		const height = clampHeight(Math.min(Math.max(wantedY, wantedX / screenRatio()), roomY, roomX / screenRatio()));
		const width = height * screenRatio();
		return clampFrame({ x: right ? anchorX : anchorX - width, y: bottom ? anchorY : anchorY - height, width, height });
	}

	function pointerInPicture(event) {
		const box = $('cropPicture').getBoundingClientRect();
		return { x: (event.clientX - box.left) / cropScale, y: (event.clientY - box.top) / cropScale };
	}

	function renderCrop() {
		$('bgTheme').checked = !background.enabled;
		$('bgCustom').checked = background.enabled;
		$('bgEditor').classList.toggle('off', !background.enabled);
		$('pickBackground').classList.toggle('off', !background.enabled);
		$('pickBackground').textContent = background.pictureUrl ? 'Changer…' : 'Choisir…';
		const ready = Boolean(background.natural && background.frame);
		$('cropPicture').hidden = !ready;
		// The saved rendering: no frame to move
		$('cropStage').classList.toggle('saved', !background.source);
		$('cropHint').hidden = !background.source;
		$('cropEmpty').hidden = Boolean(background.pictureUrl);
		if (!ready) {
			renderPreview();
			return;
		}
		const stage = $('cropStage');
		const natural = background.natural;
		const pad = 14;
		const scale = Math.min((stage.clientWidth - 2 * pad) / natural.width, (stage.clientHeight - 2 * pad) / natural.height);
		// Hidden page: laid out again when it is shown
		if (!(scale > 0)) {
			return;
		}
		cropScale = scale;
		const picture = $('cropPicture');
		picture.style.width = natural.width * scale + 'px';
		picture.style.height = natural.height * scale + 'px';
		picture.style.left = (stage.clientWidth - natural.width * scale) / 2 + 'px';
		picture.style.top = (stage.clientHeight - natural.height * scale) / 2 + 'px';
		placeFrame();
	}

	function placeFrame() {
		const frame = background.frame;
		for (const element of [$('cropFrame'), $('cropWindow')]) {
			element.style.left = frame.x * cropScale + 'px';
			element.style.top = frame.y * cropScale + 'px';
			element.style.width = frame.width * cropScale + 'px';
			element.style.height = frame.height * cropScale + 'px';
		}
		renderPreview();
		renderCropStatus();
		sendPreview();
	}

	/** Frame as fractions of the picture or video: what the host renders, cuts or sends to the case screen. */
	function frameFractions() {
		const { natural, frame } = background;
		return { x: frame.x / natural.width, y: frame.y / natural.height, width: frame.width / natural.width, height: frame.height / natural.height };
	}

	/** The kept area at the screen's ratio, with the shading the display adds behind the clock. */
	function renderPreview() {
		const preview = $('bgPreview');
		const previewVideo = $('bgPreviewVideo');
		$('bgPreviewShade').style.setProperty('--shade', background.shade);
		const frame = background.frame;
		const ready = Boolean(frame && background.natural && preview.clientWidth);
		// A video plays in the preview, cut like on the case screen
		const video = ready && background.video;
		previewVideo.hidden = !video;
		if (video) {
			if (previewVideo.getAttribute('src') !== background.pictureUrl) {
				previewVideo.src = background.pictureUrl;
				previewVideo.play().catch(() => {});
			}
			const crop = frameFractions();
			previewVideo.style.setProperty('object-view-box',
				`inset(${crop.y * 100}% ${(1 - crop.x - crop.width) * 100}% ${(1 - crop.y - crop.height) * 100}% ${crop.x * 100}%)`);
		} else if (previewVideo.getAttribute('src')) {
			previewVideo.pause();
			previewVideo.removeAttribute('src');
			previewVideo.load();
		}
		if (!ready || video) {
			preview.style.backgroundImage = 'none';
			return;
		}
		const k = preview.clientWidth / frame.width;
		preview.style.backgroundImage = 'url("' + background.pictureUrl + '")';
		preview.style.backgroundSize = background.natural.width * k + 'px ' + background.natural.height * k + 'px';
		preview.style.backgroundPosition = -frame.x * k + 'px ' + -frame.y * k + 'px';
	}

	function showBackgroundStatus(text, level) {
		const status = $('bgStatus');
		status.className = 'status ' + (level || '');
		status.textContent = text;
	}

	function renderCropStatus() {
		if (!background.source) {
			showBackgroundStatus('Image enregistrée, déjà recadrée. Pour changer le cadrage, choisissez à nouveau la photo d’origine (Changer d’image).');
			return;
		}
		const frame = background.frame;
		const size = Math.round(frame.width) + ' × ' + Math.round(frame.height);
		const upscale = background.screen.width / frame.width;
		const what = background.video ? 'de la vidéo' : 'de l’image';
		if (upscale > SOFT_UPSCALE) {
			showBackgroundStatus('Partie gardée de ' + size + ' pixels, agrandie ' + upscale.toFixed(1).replace('.', ',')
				+ ' fois sur l’écran : elle sera floue. Agrandissez le cadre ou choisissez un fichier plus grand.', 'warn');
		} else {
			showBackgroundStatus('Partie gardée : ' + size + ' pixels ' + what + ', pour un écran de '
				+ background.screen.width + ' × ' + background.screen.height + '.');
		}
	}

	/**
	 * Shows a picture or a video in the stage. crop: a saved video's frame (fractions); otherwise the largest
	 * frame, centred.
	 */
	function loadPicture(url, video, crop) {
		background.pictureUrl = url;
		background.video = Boolean(video);
		background.natural = null;
		background.frame = null;
		const image = $('cropImage');
		const player = $('cropVideo');
		image.hidden = background.video;
		player.hidden = !background.video;
		const ready = (width, height) => {
			background.natural = { width, height };
			background.frame = crop
				? clampFrame({ x: crop.x * width, y: crop.y * height, width: 0, height: crop.height * height })
				: largestFrame();
			renderCrop();
		};
		const failed = () => {
			background.source = null;
			background.pictureUrl = null;
			background.video = false;
			renderCrop();
			showBackgroundStatus('Fichier introuvable ou illisible : choisissez-en un autre.', 'bad');
		};
		if (background.video) {
			// The stage plays it too: the frame is chosen on the moving picture
			image.removeAttribute('src');
			player.onloadedmetadata = () => {
				if (player.getAttribute('src') === url) {
					ready(player.videoWidth, player.videoHeight);
					player.play().catch(() => {});
				}
			};
			player.onerror = failed;
			player.src = url;
		} else {
			player.pause();
			player.removeAttribute('src');
			player.load();
			image.onload = () => {
				// A newer pick replaced it meanwhile
				if (image.getAttribute('src') === url) {
					ready(image.naturalWidth, image.naturalHeight);
				}
			};
			image.onerror = failed;
			image.src = url;
		}
		renderCrop();
	}

	function pickBackground() {
		send({ type: 'pickBackground' });
		if (!host) {
			onPickedBackground({ source: 'design.jpg', sourceUrl: 'assets/background-jedi.jpg' });
		}
	}

	function onPickedBackground(message) {
		background.source = message.source;
		background.enabled = true;
		// Sent once the picture is laid out (placeFrame)
		previewLive = true;
		loadPicture(message.sourceUrl, message.video, null);
	}

	function startCropDrag(event, corner) {
		if (event.button !== 0 || !background.frame || !background.source) {
			return;
		}
		// A grip is inside the frame: its own drag only
		event.preventDefault();
		event.stopPropagation();
		$('cropFrame').setPointerCapture(event.pointerId);
		cropDrag = { id: event.pointerId, corner, start: { ...background.frame }, from: pointerInPicture(event) };
	}

	$('cropFrame').addEventListener('pointerdown', event => startCropDrag(event, null));
	document.querySelectorAll('.crop-grip').forEach(grip =>
		grip.addEventListener('pointerdown', event => startCropDrag(event, grip.dataset.corner)));
	$('cropFrame').addEventListener('pointermove', (event) => {
		if (!cropDrag || event.pointerId !== cropDrag.id) {
			return;
		}
		const pointer = pointerInPicture(event);
		const start = cropDrag.start;
		background.frame = cropDrag.corner
			? resizeFrame(start, cropDrag.corner, pointer)
			: clampFrame({ ...start, x: start.x + pointer.x - cropDrag.from.x, y: start.y + pointer.y - cropDrag.from.y });
		previewLive = true;
		placeFrame();
	});
	const endCropDrag = () => {
		cropDrag = null;
	};
	$('cropFrame').addEventListener('pointerup', endCropDrag);
	$('cropFrame').addEventListener('pointercancel', endCropDrag);

	// Wheel: the frame grows or shrinks around its centre
	$('cropStage').addEventListener('wheel', (event) => {
		if (!background.frame || !background.source || $('cropPicture').hidden) {
			return;
		}
		event.preventDefault();
		const frame = background.frame;
		const height = clampHeight(frame.height * (event.deltaY > 0 ? WHEEL_STEP : 1 / WHEEL_STEP));
		const width = height * screenRatio();
		background.frame = clampFrame({ x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height });
		previewLive = true;
		placeFrame();
	}, { passive: false });

	$('bgTheme').addEventListener('change', () => {
		background.enabled = false;
		renderCrop();
		previewChange();
	});
	$('bgCustom').addEventListener('change', () => {
		background.enabled = true;
		renderCrop();
		previewChange();
		if (!background.pictureUrl) {
			pickBackground();
		}
	});
	$('pickBackground').addEventListener('click', pickBackground);
	$('cropEmpty').addEventListener('click', pickBackground);

	function renderShade() {
		$('bgShadeValue').textContent = Math.round(background.shade * 100) + ' %';
		// Red up to the thumb's centre: the thumb (16 px) travels the track minus its own width
		const slider = $('bgShade');
		const share = Number(slider.value) / Number(slider.max || 100);
		slider.style.setProperty('--fill', 'calc(8px + ' + share + ' * (100% - 16px))');
	}
	$('bgShade').addEventListener('input', () => {
		background.shade = Number($('bgShade').value) / 100;
		renderShade();
		renderPreview();
		previewChange();
	});

	/** The saved background (state, or after a save): a picture's rendering alone, or a video with its frame. */
	function showBackground(state) {
		background.enabled = Boolean(state.enabled);
		// A saved video stays the source: its frame can be moved again
		background.source = state.video ? state.source : null;
		background.maxShade = Number.isFinite(state.maxShade) ? state.maxShade : background.maxShade;
		background.shade = Number.isFinite(state.shade) ? Math.min(state.shade, background.maxShade) : background.shade;
		if (state.size) {
			background.screen = state.size;
		}
		$('bgShade').max = Math.round(background.maxShade * 100);
		$('bgShade').value = Math.round(background.shade * 100);
		renderShade();
		if (state.imageUrl) {
			loadPicture(state.imageUrl, state.video, state.video ? state.crop : null);
		} else {
			background.pictureUrl = null;
			background.video = false;
			background.natural = null;
			background.frame = null;
			renderCrop();
		}
	}

	/** { enabled, shade, source?, crop? }: the picture or video and its frame (fractions) while one is being cropped. */
	function readBackground() {
		const result = { enabled: background.enabled, shade: background.shade };
		const { source, natural, frame } = background;
		if (source && natural && frame) {
			result.source = source;
			result.crop = frameFractions();
		}
		return result;
	}

	// ---------- Host messages ----------

	function onState(state) {
		if (Boolean(state.completed) !== model.settingsMode) {
			setMode(Boolean(state.completed));
		}
		customActions = (state.customActions || []).map(a => ({ id: a.id, name: a.name, kind: a.kind, target: a.target }));
		renderCustomActions();
		if (state.gameView) {
			showGameView(state.gameView);
		}
		showLayout(state.layout);
		showHome(state.home);
		if (state.energy) {
			showEnergy(state.energy);
		}
		if (state.background) {
			showBackground(state.background);
		}
		showPalettes(state);
		const weather = state.weather;
		if (weather) {
			$('weatherEnabled').checked = Boolean(weather.enabled);
			if (weather.latitude != null && weather.longitude != null) {
				weatherPlace = { place: weather.place, latitude: weather.latitude, longitude: weather.longitude };
				$('placeQuery').value = weather.place || '';
				renderPlaceStatus();
			}
		}
		model.state = state;
		model.caseScreen = guessCaseScreen(state.screens, state.caseSize);
		if (model.step === 0) {
			renderScreens();
		}
		if (!model.hardwareFilled) {
			model.hardwareFilled = true;
			// First run: the shipped captions describe the author's machine, the detection is closer
			fillHardware(state.completed ? state.hardware : state.detected);
		}
		const detected = state.detected;
		$('detectedText').textContent = 'Détecté : ' + [detected.cpuMaker, detected.cpuModel].join(' ').trim()
			+ ' · ' + [detected.gpuMaker, detected.gpuModel].join(' ').trim() + ' · ' + detected.vramTotalGb + ' Go';
		renderHwInfo();
	}

	function onHwInfo(hwinfo) {
		model.hwinfo = hwinfo;
		updateSensorChoices();
		renderHwInfo();
		renderSensors();
		if (model.step === LAST_STEP) {
			renderSummary();
		}
	}

	function dispatch(message) {
		switch (message.type) {
			case 'state':
				onState(message);
				break;
			case 'hwinfo':
				onHwInfo(message);
				break;
			case 'places':
				onPlaces(message);
				break;
			case 'hwinfoConfigured':
				onHwInfoConfigured(message);
				break;
			case 'saveFailed':
				$('saveError').hidden = false;
				$('next').disabled = false;
				if (model.settingsMode) {
					showFootStatus('Enregistrement impossible : voir le journal', true);
				}
				break;
			case 'pickedScript':
				onPickedScript(message);
				break;
			case 'pickedBackground':
				onPickedBackground(message);
				break;
			case 'backgroundFailed':
				showBackgroundStatus(message.message, 'bad');
				break;
			case 'homeCatalog':
				onHomeCatalog(message);
				break;
			case 'processes':
				openProcesses = message.processes || [];
				renderProcessPick();
				break;
			case 'goto':
				goTo(message.step);
				break;
			case 'saved':
				// The picture just cropped is deleted: only its rendering is shown from now on
				if (message.background) {
					showBackground(message.background);
				}
				$('next').disabled = false;
				// A token typed is now the saved one
				if ($('homeToken').value.trim()) {
					homeSetup.hasToken = true;
					$('homeToken').value = '';
					$('homeToken').placeholder = 'Enregistré (laisser vide pour le garder)';
				}
				homeSetup.forget = false;
				renderHomeDisconnect();
				showFootStatus('Réglages enregistrés et appliqués');
				break;
			case 'configExported':
				showFootStatus('Configuration exportée' + (message.withBackground ? ', image de fond comprise' : '') + ' : ' + message.name);
				break;
			case 'configFailed':
				showFootStatus(message.message, true);
				break;
		}
	}

	const startStep = Number(new URLSearchParams(location.search).get('step')) || 0;
	goTo(startStep);

	if (host) {
		host.addEventListener('message', event => dispatch(event.data));
		send({ type: 'ready' });
	}
	else {
		// Design mode: the author's setup, HWiNFO in French
		const sensorCpu = 'CPU [#0]: AMD Ryzen 7 9800X3D: Enhanced';
		const sensorGpu = 'GPU [#0]: NVIDIA GeForce RTX 4090: ';
		dispatch({
			type: 'processes',
			processes: [
				{ exe: 'Discord.exe', name: 'Discord' },
				{ exe: 'Hades2.exe', name: 'Hades II' },
				{ exe: 'Spotify.exe', name: 'Spotify Premium' }
			]
		});
		dispatch({
			type: 'state',
			// "?mode=settings" previews the settings window instead of the first-run wizard
			completed: new URLSearchParams(location.search).get('mode') === 'settings',
			customActions: [
				{ id: 'tw1', name: 'Twitch', kind: 'url', target: 'https://www.twitch.tv' },
				{ id: 'bk1', name: 'Sauvegarde', kind: 'script', target: 'D:\\Scripts\\sauvegarde.ps1' }
			],
			energy: { pricePerKwh: 0.1952, otherWatts: 40, psuEfficiency: 90, show: true },
			theme: new URLSearchParams(location.search).get('theme') || 'sith',
			themes: [{ id: 'sith', name: 'Mustafar · volcan' }, { id: 'jedi', name: 'Tatooine · désert' }, { id: 'coruscant', name: 'Coruscant · ville' }, { id: 'dagobah', name: 'Dagobah · marais' }],
			palette: new URLSearchParams(location.search).get('palette') || ({ jedi: 'blue', coruscant: 'violet', dagobah: 'green' }[new URLSearchParams(location.search).get('theme')] || 'red'),
			palettes: [
				{ id: 'red', name: 'Rouge', color: '#FF1F33' },
				{ id: 'blue', name: 'Bleu', color: '#288CFF' },
				{ id: 'green', name: 'Vert', color: '#2ED65C' },
				{ id: 'violet', name: 'Violet', color: '#A646FF' },
				{ id: 'yellow', name: 'Jaune', color: '#FFCC22' },
				{ id: 'orange', name: 'Orange', color: '#FF7A1A' },
				{ id: 'white', name: 'Blanc', color: '#E2EAF6' }
			],
			themePalettes: { sith: 'red', jedi: 'blue', coruscant: 'violet', dagobah: 'green' },
			// "?background=<picture url>&saved=1": that picture as the saved rendering (see the picked one below)
			background: new URLSearchParams(location.search).get('saved') === '1'
				? { enabled: true, imageUrl: new URLSearchParams(location.search).get('background'), shade: 0.4, maxShade: 0.8, size: { width: 682, height: 2560 } }
				: { enabled: false, shade: 0.4, maxShade: 0.8, size: { width: 682, height: 2560 } },
			gameView: { autoGame: new URLSearchParams(location.search).get('autoGame') !== 'off', autoNormal: true, autoNormalDelaySec: 20, transition: 'morph', detectEngines: true, extraGames: [{ exe: 'TFTClient-Win64-Shipping.exe', name: 'TFT' }] },
			caseSize: { width: 682, height: 2560 },
			screens: [
				{ number: 1, name: 'DISPLAY1', x: -682, y: 1440, width: 682, height: 2560, primary: false },
				{ number: 2, name: 'DISPLAY2', x: 0, y: 0, width: 3440, height: 1440, primary: true }
			],
			hardware: { cpuMaker: 'AMD', cpuModel: 'Ryzen 7 9800X3D', gpuMaker: 'NVIDIA', gpuModel: 'GeForce RTX 4090', vramTotalGb: 24 },
			detected: { cpuMaker: 'AMD', cpuModel: 'Ryzen 7 9800X3D', gpuMaker: 'NVIDIA', gpuModel: 'GeForce RTX 4090', vramTotalGb: 24 },
			hwInfoPath: 'C:\\Program Files\\HWiNFO64\\HWiNFO64.exe',
			drives: [
				{ name: 'C:', label: 'Windows', disk: 0, model: 'Samsung SSD 9100 PRO 2TB' },
				{ name: 'D:', label: 'Données', disk: 0, model: 'Samsung SSD 9100 PRO 2TB' },
				{ name: 'E:', label: 'Jeux', disk: 1, model: 'Samsung SSD 990 PRO 4TB' }
			]
		});
		dispatch({
			type: 'hwinfo',
			running: true,
			entries: [
				{ sensor: sensorCpu, label: 'CPU (Tctl/Tdie)', text: '52.2 °C' },
				{ sensor: sensorCpu, label: 'Consommation d\'énergie totale du CPU', text: '33.013 W' },
				{ sensor: sensorGpu, label: 'Température GPU', text: '41.0 °C' },
				{ sensor: sensorGpu, label: 'GPU Consommation d\'énergie', text: '28.410 W' },
				{ sensor: sensorGpu, label: 'Charge du cœur du GPU', text: '3.0 %' },
				{ sensor: sensorGpu, label: 'Utilisation de la mémoire GPU', text: '11.2 %' },
				{ sensor: 'PresentMon [dwm.exe]', label: "Fréquence d'images Presented (avg)", text: '38.0 FPS' },
				{ sensor: 'PresentMon [dwm.exe]', label: "Fréquence d'images Displayed (avg)", text: '38.0 FPS' },
				{ sensor: 'S.M.A.R.T.: Samsung SSD 9100 PRO 2TB (S7YFNJ0Y123456Z) [C:, D:]', label: 'Température du disque', text: '53 °C' },
				{ sensor: 'S.M.A.R.T.: Samsung SSD 9100 PRO 2TB (S7YFNJ0Y123456Z) [C:, D:]', label: 'Température du disque 2', text: '61 °C' },
				{ sensor: 'S.M.A.R.T.: Samsung SSD 990 PRO 4TB (S7DPNU0X123456Y) [E:]', label: 'Température du disque', text: '40 °C' }
			],
			matches: { cpuTemp: 0, cpuPower: 1, gpuTemp: -1, gpuPower: -1, gpuLoad: 4, gpuVram: 5 }
		});
		// "?background=<picture url>": that picture just picked, being cropped
		const designPicture = new URLSearchParams(location.search).get('background');
		if (designPicture && new URLSearchParams(location.search).get('saved') !== '1') {
			dispatch({ type: 'pickedBackground', source: 'design', sourceUrl: designPicture, video: /\.(mp4|webm)$/i.test(designPicture) });
		}
	}
})();
