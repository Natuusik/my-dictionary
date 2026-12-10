// =====================================================================
// ВСТАВЬТЕ ВАШИ ДАННЫЕ ИЗ SUPABASE (Project Settings -> API)
// =====================================================================
const SUPABASE_URL = 'https://oxinddpmnblggssmcpbc.supabase.co';
const SUPABASE_KEY = 'sb_publishable_buNcB1Gf3j4R0z68CwTSgQ__WHMuxFY';
const VOICE_BUCKET_NAME = 'voice-notes';
// =====================================================================

let supabaseClient = null;
let foldersMap = { "Папка №1": [] };
let currentFolder = "Папка №1";

let trainingQueue = [];
let currentIndex = 0;
let isTraining = false;
let countdownInterval = null;
let nextStepTimeout = null;

const audioCache = new Map();
let activeAudio = null;

// Состояние активной записи своего голоса
let activeRecorder = null;
let activeRecordingKey = null; // например: "123_en"
let recordedChunks = [];

const FAVORITE_FOLDER_NAME = "⭐ Избранное";

// --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ДЛЯ СВОЕГО ГОЛОСА ---
function findWordById(id) {
    let targetWord = null;
    Object.keys(foldersMap).forEach(folder => {
        const found = (foldersMap[folder] || []).find(w => String(w.id) === String(id));
        if (found) targetWord = found;
    });
    return targetWord;
}

function getCustomAudioUrl(wordObj, lang) {
    if (!wordObj) return null;
    return lang === 'ru' ? wordObj.audioRuCustomUrl : wordObj.audioEnCustomUrl;
}

function setCustomAudioUrl(wordObj, lang, url) {
    if (!wordObj) return;
    if (lang === 'ru') {
        wordObj.audioRuCustomUrl = url;
    } else {
        wordObj.audioEnCustomUrl = url;
    }
}

function ensureCustomVoiceOptions() {
    ['voiceEnSelect', 'voiceRuSelect'].forEach(selectId => {
        const select = document.getElementById(selectId);
        if (!select) return;
        const exists = Array.from(select.options).some(opt => opt.value === 'custom');
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = 'custom';
            opt.textContent = '🎙️ Мой голос';
            select.appendChild(opt);
        }
    });
}

function playWordVoicePreview(id, lang) {
    const word = findWordById(id);
    if (!word) return;

    const customUrl = getCustomAudioUrl(word, lang);
    const text = lang === 'ru' ? (word.ru || word.en) : word.en;
    if (!customUrl && !text) return;

    if (activeAudio) {
        activeAudio.pause();
    }

    if (customUrl) {
        const audio = new Audio(customUrl);
        audio.currentTime = 0;
        activeAudio = audio;
        audio.play().catch(err => console.error("Ошибка воспроизведения записи:", err));
    } else {
        speakText(text, lang, null, null);
    }
}

async function toggleRecordWordVoice(id, lang) {
    const key = `${id}_${lang}`;

    // Если сейчас идёт запись именно этого слова и языка — останавливаем её
    if (activeRecorder && activeRecorder.state === 'recording' && activeRecordingKey === key) {
        activeRecorder.stop();
        return;
    }

    // Если шла запись другого слова — сначала остановим её
    if (activeRecorder && activeRecorder.state === 'recording') {
        activeRecorder.stop();
        return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert("Ваш браузер не поддерживает запись с микрофона.");
        return;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recordedChunks = [];

        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');

        const recorder = mimeType
            ? new MediaRecorder(stream, { mimeType })
            : new MediaRecorder(stream);

        recorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) {
                recordedChunks.push(event.data);
            }
        };

        recorder.onstop = async () => {
            stream.getTracks().forEach(track => track.stop());

            const blob = new Blob(recordedChunks, { type: recorder.mimeType || 'audio/webm' });
            recordedChunks = [];
            activeRecorder = null;
            activeRecordingKey = null;

            renderUI();
            await uploadAndSaveCustomVoice(id, lang, blob);
        };

        activeRecorder = recorder;
        activeRecordingKey = key;
        recorder.start();
        renderUI();
    } catch (err) {
        alert("Не удалось получить доступ к микрофону: " + err.message);
    }
}

async function uploadAndSaveCustomVoice(id, lang, blob) {
    if (!blob || blob.size === 0) return;

    const columnName = lang === 'ru' ? 'audio_ru_custom_url' : 'audio_en_custom_url';
    const useColumnName = lang === 'ru' ? 'use_custom_ru' : 'use_custom_en';
    const ext = blob.type.includes('ogg') ? 'ogg' : 'webm';
    const filePath = `custom/${id}_${lang}_${Date.now()}.${ext}`;

    if (supabaseClient) {
        const { error: uploadError } = await supabaseClient.storage
            .from(VOICE_BUCKET_NAME)
            .upload(filePath, blob, {
                contentType: blob.type || 'audio/webm',
                upsert: true
            });

        if (uploadError) {
            alert("Ошибка загрузки голоса в хранилище: " + uploadError.message);
            return;
        }

        const { data: urlData } = supabaseClient.storage
            .from(VOICE_BUCKET_NAME)
            .getPublicUrl(filePath);

        const publicUrl = urlData?.publicUrl;
        if (!publicUrl) {
            alert("Не удалось получить ссылку на записанный файл.");
            return;
        }

        const { error: dbError } = await supabaseClient
            .from('words_dictation')
            .update({
                [columnName]: publicUrl,
                [useColumnName]: true
            })
            .eq('id', id);

        if (dbError) {
            alert("Ошибка сохранения ссылки в базу: " + dbError.message);
            return;
        }

        Array.from(audioCache.keys()).forEach(k => {
            if (k.startsWith(`${lang}:`) || k.includes(`/${id}_${lang}_`)) {
                audioCache.delete(k);
            }
        });

        await loadFromDatabase();
    } else {
        const localUrl = URL.createObjectURL(blob);
        const word = findWordById(id);
        if (word) {
            setCustomAudioUrl(word, lang, localUrl);
            if (lang === 'ru') word.useCustomRu = true;
            else word.useCustomEn = true;
        }
        renderUI();
    }
}

async function toggleUseCustomVoice(id, lang, checked) {
    const word = findWordById(id);
    if (!word) return;

    const customUrl = getCustomAudioUrl(word, lang);
    if (checked && !customUrl) {
        alert("Сначала запишите свой голос для этого языка!");
        renderUI();
        return;
    }

    const propName = lang === 'ru' ? 'useCustomRu' : 'useCustomEn';
    const colName = lang === 'ru' ? 'use_custom_ru' : 'use_custom_en';

    word[propName] = checked;

    if (supabaseClient) {
        const { error } = await supabaseClient
            .from('words_dictation')
            .update({ [colName]: checked })
            .eq('id', id);

        if (error) {
            alert("Ошибка сохранения галочки: " + error.message);
        }
    }

    renderUI();
}

async function deleteCustomVoice(id, lang, event) {
    if (event) event.stopPropagation();

    const langLabel = lang === 'ru' ? 'русский' : 'английский';
    if (!confirm(`Удалить ваш записанный ${langLabel} голос для этого слова?`)) return;

    const columnName = lang === 'ru' ? 'audio_ru_custom_url' : 'audio_en_custom_url';
    const useColumnName = lang === 'ru' ? 'use_custom_ru' : 'use_custom_en';

    if (supabaseClient) {
        const { error } = await supabaseClient
            .from('words_dictation')
            .update({
                [columnName]: null,
                [useColumnName]: false
            })
            .eq('id', id);

        if (error) {
            alert("Ошибка удаления озвучки: " + error.message);
            return;
        }
        await loadFromDatabase();
    } else {
        const word = findWordById(id);
        if (word) {
            setCustomAudioUrl(word, lang, null);
            if (lang === 'ru') word.useCustomRu = false;
            else word.useCustomEn = false;
        }
        renderUI();
    }
}

// --- ИНИЦИАЛИЗАЦИЯ И СТАРТ ПРИЛОЖЕНИЯ ---
async function initApp() {
    ensureCustomVoiceOptions();
    const statusBadge = document.getElementById('db-status');
    
    if (SUPABASE_URL.includes('ВАШ_ПРОЕКТ')) {
        if (statusBadge) {
            statusBadge.textContent = "Нет ключей API";
            statusBadge.className = "text-[10px] bg-amber-500 text-white px-2 py-0.5 rounded-full";
        }
        renderUI();
        return;
    }

    try {
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
        
        // Загружаем данные из базы
        await loadFromDatabase();
        
        // Восстанавливаем настройки и выбранную папку из памяти браузера
        loadUserSettings();

        if (statusBadge) {
            statusBadge.textContent = "Онлайн (БД)";
            statusBadge.className = "text-[10px] bg-emerald-500 text-white px-2 py-0.5 rounded-full";
        }
    } catch (err) {
        console.error("Ошибка инициализации Supabase:", err);
        if (statusBadge) {
            statusBadge.textContent = "Ошибка БД";
            statusBadge.className = "text-[10px] bg-rose-500 text-white px-2 py-0.5 rounded-full";
        }
        renderUI();
    }
}

// --- ЗАГРУЗКА ИЗ БАЗЫ ДАННЫХ ---
async function loadFromDatabase() {
    if (!supabaseClient) return;

    const { data, error } = await supabaseClient
        .from('words_dictation')
        .select('*')
        .order('created_at', { ascending: true });

    if (error) {
        console.error("Ошибка загрузки из Supabase:", error.message);
        return;
    }

    foldersMap = { "Папка №1": [], [FAVORITE_FOLDER_NAME]: [] };

    if (data && data.length > 0) {
        data.forEach(row => {
            const folderName = row.folder_name || "Папка №1";
            if (!foldersMap[folderName]) {
                foldersMap[folderName] = [];
            }
            
            const wordObj = {
                id: row.id,
                en: row.word_en,
                ru: row.word_ru || '',
                audioEnUrl: row.audio_en_url,
                audioRuUrl: row.audio_ru_url,
                audioEnFemaleUrl: row.audio_en_female_url, 
                audioRuFemaleUrl: row.audio_ru_female_url,
                audioEnCustomUrl: row.audio_en_custom_url || null,
                audioRuCustomUrl: row.audio_ru_custom_url || null,
                useCustomEn: !!row.use_custom_en,
                useCustomRu: !!row.use_custom_ru,
                isFavorite: !!row.is_favorite
            };

            foldersMap[folderName].push(wordObj);

            if (wordObj.isFavorite) {
                if (!foldersMap[FAVORITE_FOLDER_NAME]) foldersMap[FAVORITE_FOLDER_NAME] = [];
                if (!foldersMap[FAVORITE_FOLDER_NAME].some(w => w.id === wordObj.id)) {
                    foldersMap[FAVORITE_FOLDER_NAME].push(wordObj);
                }
            }
        });
    }

    const savedFolder = localStorage.getItem('user_folder');
    if (savedFolder && (savedFolder === "ALL_FOLDERS" || foldersMap[savedFolder])) {
        currentFolder = savedFolder;
    } else {
        const folderKeys = Object.keys(foldersMap);
        currentFolder = folderKeys.length > 0 ? folderKeys[0] : "Папка №1";
    }

    renderUI();
}

// --- ОТРИСОВКА ИНТЕРФЕЙСА ---
function renderUI() {
    ensureCustomVoiceOptions();

    const select = document.getElementById('folder-select');
    if (!select) return;
    
    select.innerHTML = '';
    
    const folderNames = Object.keys(foldersMap).filter(name => name !== FAVORITE_FOLDER_NAME);
    if (!foldersMap[FAVORITE_FOLDER_NAME]) foldersMap[FAVORITE_FOLDER_NAME] = [];
    
    // 1. Опция "Все папки" (Микс)
    const allOpt = document.createElement('option');
    allOpt.value = "ALL_FOLDERS";
    let totalAllWords = 0;
    Object.keys(foldersMap).forEach(key => {
        if (key !== FAVORITE_FOLDER_NAME) totalAllWords += (foldersMap[key] || []).length;
    });
    allOpt.textContent = `📚 Все папки (Микс) (${totalAllWords})`;
    if (currentFolder === "ALL_FOLDERS") allOpt.selected = true;
    select.appendChild(allOpt);

    // 2. Опция "Избранное"
    const favOpt = document.createElement('option');
    favOpt.value = FAVORITE_FOLDER_NAME;
    favOpt.textContent = `${FAVORITE_FOLDER_NAME} (${foldersMap[FAVORITE_FOLDER_NAME].length})`;
    if (currentFolder === FAVORITE_FOLDER_NAME) favOpt.selected = true;
    select.appendChild(favOpt);

    // 3. Остальные папки
    folderNames.forEach(name => {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = `${name} (${(foldersMap[name] || []).length})`;
        if (name === currentFolder) option.selected = true;
        select.appendChild(option);
    });

    const listContainer = document.getElementById('words-list');
    if (!listContainer) return;
    
    listContainer.innerHTML = '';
    
    let words = [];
    if (currentFolder === "ALL_FOLDERS") {
        Object.keys(foldersMap).forEach(key => {
            if (key !== FAVORITE_FOLDER_NAME) {
                words = words.concat(foldersMap[key]);
            }
        });
        words = Array.from(new Set(words.map(w => w.id))).map(id => words.find(w => w.id === id));
    } else {
        words = foldersMap[currentFolder] || [];
    }
    
    const badge = document.getElementById('total-words-badge');
    if (badge) badge.textContent = `${words.length} слов`;

    if (words.length === 0) {
        listContainer.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">Папка пуста. Добавьте слова выше.</p>';
        return;
    }

    words.forEach((item) => {
        const isFav = foldersMap[FAVORITE_FOLDER_NAME] && foldersMap[FAVORITE_FOLDER_NAME].some(w => String(w.id) === String(item.id));
        const isRecEn = activeRecordingKey === `${item.id}_en`;
        const isRecRu = activeRecordingKey === `${item.id}_ru`;
        const hasCustomEn = !!item.audioEnCustomUrl;
        const hasCustomRu = !!item.audioRuCustomUrl;
        
        const div = document.createElement('div');
        div.className = 'flex justify-between items-center gap-2 bg-slate-50 px-3 py-2 rounded-xl border border-slate-100 text-sm';
        div.innerHTML = `
            <div class="min-w-0">
                <span class="font-bold text-slate-800">${item.en}</span>
                <span class="text-slate-500"> — ${item.ru || '<i class="text-rose-400 text-xs">нет перевода</i>'}</span>
                ${item.audioEnUrl ? '<span class="ml-1 text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded">HD MP3</span>' : ''}
            </div>
            <div class="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                <!-- Блок EN -->
                <div class="flex items-center gap-1 bg-white px-1.5 py-0.5 rounded-lg border border-slate-200">
                    <button onclick="toggleRecordWordVoice('${item.id}', 'en')" class="px-1 py-0.5 rounded text-[11px] font-semibold transition ${isRecEn ? 'bg-rose-600 text-white animate-pulse' : (hasCustomEn ? 'text-indigo-700 hover:bg-indigo-50' : 'text-slate-500 hover:bg-slate-100')}" title="${isRecEn ? 'Остановить запись EN' : 'Записать свой голос (EN)'}">${isRecEn ? '⏹ EN' : '🎙️ EN'}</button>
                    ${hasCustomEn ? `
                        <label class="inline-flex items-center gap-1 cursor-pointer select-none text-[11px] text-indigo-700" title="Использовать мой голос для EN">
                            <input type="checkbox" ${item.useCustomEn ? 'checked' : ''} onchange="toggleUseCustomVoice('${item.id}', 'en', this.checked)" class="accent-indigo-600 w-3.5 h-3.5 cursor-pointer">
                        </label>
                        <button onclick="playWordVoicePreview('${item.id}', 'en')" class="text-indigo-600 hover:text-indigo-800 px-0.5 transition" title="Прослушать свой голос (EN)">🎧</button>
                        <button onclick="deleteCustomVoice('${item.id}', 'en', event)" class="text-slate-400 hover:text-rose-500 px-0.5 text-xs transition" title="Удалить голос EN">🗑️</button>
                    ` : ''}
                </div>

                <!-- Блок RU -->
                <div class="flex items-center gap-1 bg-white px-1.5 py-0.5 rounded-lg border border-slate-200">
                    <button onclick="toggleRecordWordVoice('${item.id}', 'ru')" class="px-1 py-0.5 rounded text-[11px] font-semibold transition ${isRecRu ? 'bg-rose-600 text-white animate-pulse' : (hasCustomRu ? 'text-violet-700 hover:bg-violet-50' : 'text-slate-500 hover:bg-slate-100')}" title="${isRecRu ? 'Остановить запись RU' : 'Записать свой голос (RU)'}">${isRecRu ? '⏹ RU' : '🎙️ RU'}</button>
                    ${hasCustomRu ? `
                        <label class="inline-flex items-center gap-1 cursor-pointer select-none text-[11px] text-violet-700" title="Использовать мой голос для RU">
                            <input type="checkbox" ${item.useCustomRu ? 'checked' : ''} onchange="toggleUseCustomVoice('${item.id}', 'ru', this.checked)" class="accent-violet-600 w-3.5 h-3.5 cursor-pointer">
                        </label>
                        <button onclick="playWordVoicePreview('${item.id}', 'ru')" class="text-violet-600 hover:text-violet-800 px-0.5 transition" title="Прослушать свой голос (RU)">🎧</button>
                        <button onclick="deleteCustomVoice('${item.id}', 'ru', event)" class="text-slate-400 hover:text-rose-500 px-0.5 text-xs transition" title="Удалить голос RU">🗑️</button>
                    ` : ''}
                </div>

                <button onclick="toggleFavorite('${item.id}')" class="text-slate-400 hover:text-amber-500 px-1 transition text-base" title="${isFav ? 'Убрать из избранного' : 'В избранное'}">${isFav ? '⭐' : '☆'}</button>
                <button onclick="editWord('${item.id}')" class="text-slate-400 hover:text-emerald-600 px-1 transition" title="Редактировать">✏️</button>
                <button onclick="deleteWord('${item.id}')" class="text-slate-400 hover:text-rose-500 px-1 font-bold transition" title="Удалить">✕</button>
            </div>
        `;
        listContainer.appendChild(div);
    });
}

// --- УПРАВЛЕНИЕ ИЗБРАННЫМ ---
async function toggleFavorite(id) {
    let targetWord = null;
    Object.keys(foldersMap).forEach(folder => {
        const found = (foldersMap[folder] || []).find(w => String(w.id) === String(id));
        if (found) targetWord = found;
    });

    if (!targetWord) return;

    const isFavNow = foldersMap[FAVORITE_FOLDER_NAME].some(w => String(w.id) === String(id));

    if (isFavNow) {
        foldersMap[FAVORITE_FOLDER_NAME] = foldersMap[FAVORITE_FOLDER_NAME].filter(w => String(w.id) !== String(id));
        targetWord.isFavorite = false;
    } else {
        if (!foldersMap[FAVORITE_FOLDER_NAME].some(w => String(w.id) === String(id))) {
            foldersMap[FAVORITE_FOLDER_NAME].push(targetWord);
        }
        targetWord.isFavorite = true;
    }

    if (supabaseClient) {
        try {
            await supabaseClient
                .from('words_dictation')
                .update({ is_favorite: !isFavNow })
                .eq('id', id);
        } catch (e) {
            console.log("Сохранено локально");
        }
    }

    renderUI();
}

// --- УПРАВЛЕНИЕ ПАПКАМИ ---
function selectFolder() {
    const select = document.getElementById('folder-select');
    if (select) {
        currentFolder = select.value;
        saveUserSettings();
        renderUI();
    }
}

function createNewFolder() {
    const nextNum = Object.keys(foldersMap).length + 1;
    const name = prompt("Введите название новой папки:", `Папка №${nextNum}`);
    if (name && name.trim()) {
        const cleanName = name.trim();
        if (cleanName === FAVORITE_FOLDER_NAME || cleanName === "ALL_FOLDERS") {
            alert("Это зарезервированное имя!");
            return;
        }
        if (!foldersMap[cleanName]) {
            foldersMap[cleanName] = [];
        }
        currentFolder = cleanName;
        saveUserSettings();
        renderUI();
    }
}

async function deleteCurrentFolder() {
    if (currentFolder === FAVORITE_FOLDER_NAME) {
        if (!confirm("Очистить весь список избранного?")) return;
        foldersMap[FAVORITE_FOLDER_NAME] = [];
        renderUI();
        return;
    }

    if (currentFolder === "ALL_FOLDERS") {
        alert("Нельзя удалить режим общего микса!");
        return;
    }

    if (!confirm(`Удалить папку "${currentFolder}" и все её слова из облака?`)) return;

    if (supabaseClient) {
        await supabaseClient
            .from('words_dictation')
            .delete()
            .eq('folder_name', currentFolder);
    }

    delete foldersMap[currentFolder];
    if (Object.keys(foldersMap).length === 0) {
        foldersMap["Папка №1"] = [];
    }
    currentFolder = Object.keys(foldersMap)[0];
    saveUserSettings();
    renderUI();
}

// --- ДОБАВЛЕНИЕ И РЕДАКТИРОВАНИЕ СЛОВ ---
async function addNewSingleWord() {
    const englishInput = document.getElementById('sourceWord');
    const russianInput = document.getElementById('targetWord');
    
    const englishWord = englishInput ? englishInput.value.trim() : '';
    const russianWord = russianInput ? russianInput.value.trim() : '';

    if (!englishWord || !russianWord) {
        alert("Пожалуйста, заполните оба поля: и слово, и перевод!");
        return;
    }

    const targetFolderForAdd = (currentFolder === "ALL_FOLDERS" || currentFolder === FAVORITE_FOLDER_NAME) ? "Папка №1" : currentFolder;

    const rowsToInsert = [{
        folder_name: targetFolderForAdd,
        word_en: englishWord,
        word_ru: russianWord
    }];

    if (supabaseClient) {
        const { error } = await supabaseClient
            .from('words_dictation')
            .insert(rowsToInsert);
        
        if (error) {
            alert("Ошибка сохранения: " + error.message);
        } else {
            if (englishInput) englishInput.value = '';
            if (russianInput) russianInput.value = '';
            await loadFromDatabase();
        }
    } else {
        if (!foldersMap[targetFolderForAdd]) foldersMap[targetFolderForAdd] = [];
        foldersMap[targetFolderForAdd].push({ id: Date.now(), en: englishWord, ru: russianWord });
        if (englishInput) englishInput.value = '';
        if (russianInput) russianInput.value = '';
        renderUI();
    }
}

async function editWord(id) {
    let targetWord = null;
    Object.keys(foldersMap).forEach(folder => {
        const found = (foldersMap[folder] || []).find(w => String(w.id) === String(id));
        if (found) targetWord = found;
    });

    if (!targetWord) return;

    const newEn = prompt("Редактировать английское слово/фразу:", targetWord.en);
    if (newEn === null) return;

    const newRu = prompt("Редактировать перевод:", targetWord.ru);
    if (newRu === null) return;

    const cleanEn = newEn.trim();
    const cleanRu = newRu.trim();

    if (!cleanEn) {
        alert("Английское слово не может быть пустым!");
        return;
    }

    if (supabaseClient) {
        const { error } = await supabaseClient
            .from('words_dictation')
            .update({
                word_en: cleanEn,
                word_ru: cleanRu,
                audio_en_url: null,
                audio_en_female_url: null,
                audio_ru_url: null,
                audio_ru_female_url: null
            })
            .eq('id', id);
        
        if (error) {
            alert("Ошибка при редактировании: " + error.message);
        } else {
            await loadFromDatabase();
        }
    } else {
        targetWord.en = cleanEn;
        targetWord.ru = cleanRu;
        renderUI();
    }
}

async function deleteWord(id) {
    if (supabaseClient) {
        await supabaseClient
            .from('words_dictation')
            .delete()
            .eq('id', id);
        await loadFromDatabase();
    } else {
        Object.keys(foldersMap).forEach(folder => {
            foldersMap[folder] = (foldersMap[folder] || []).filter(w => String(w.id) !== String(id));
        });
        renderUI();
    }
}

async function clearFolderWords() {
    if (currentFolder === FAVORITE_FOLDER_NAME) {
        if (!confirm("Очистить все избранные слова?")) return;
        foldersMap[FAVORITE_FOLDER_NAME] = [];
        renderUI();
        return;
    }
    if (!confirm("Очистить все слова в этой папке?")) return;
    await deleteCurrentFolder();
}

// --- БУФЕР ОБМЕНА И ПЕРЕВОД ---
async function pasteFromClipboard(elementId = 'sourceWord') {
    try {
        const text = await navigator.clipboard.readText();
        const el = document.getElementById(elementId);
        if (el) el.value = text;
    } catch (err) {
        console.error("Не удалось прочитать буфер обмена:", err);
    }
}

async function translateWord() {
    const textInput = document.getElementById('sourceWord');
    const targetInput = document.getElementById('targetWord');
    const text = textInput ? textInput.value.trim() : '';

    if (!text) {
        alert("Сначала введите английское слово в первое поле для перевода!");
        return;
    }

    try {
        if (targetInput) targetInput.placeholder = "Переводим...";
        const response = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|ru`);
        const data = await response.json();
        
        if (data && data.responseData && data.responseData.translatedText) {
            if (targetInput) targetInput.value = data.responseData.translatedText;
        } else {
            if (targetInput) targetInput.placeholder = "Не удалось перевести";
        }
    } catch (err) {
        console.error("Ошибка перевода:", err);
        if (targetInput) targetInput.placeholder = "Ошибка перевода";
    }
}

// --- АУДИО И ОЗВУЧКА (Независимый выбор голосов) ---
function getEnglishVoiceType() {
    const select = document.getElementById('voiceEnSelect');
    return select ? select.value : 'pro';
}

function getRussianVoiceType() {
    const select = document.getElementById('voiceRuSelect');
    return select ? select.value : 'female';
}

function resolveVoiceUrl(item, lang, voiceType) {
    if (!item) return '';
    if (lang === 'en') {
        if ((item.useCustomEn || voiceType === 'custom') && item.audioEnCustomUrl) {
            return item.audioEnCustomUrl;
        }
        if (voiceType === 'female') return item.audioEnFemaleUrl || item.audioEnUrl || '';
        return item.audioEnUrl || '';
    } else {
        if ((item.useCustomRu || voiceType === 'custom') && item.audioRuCustomUrl) {
            return item.audioRuCustomUrl;
        }
        if (voiceType === 'female') return item.audioRuFemaleUrl || item.audioRuUrl || '';
        return item.audioRuUrl || '';
    }
}

function getAudioUrl(text, langCode, customUrl) {
    if (customUrl) return customUrl;
    return `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${langCode}&q=${encodeURIComponent(text)}`;
}

function preloadAudio(text, langCode, customUrl = null) {
    if (!text || text === '—') return;
    const key = customUrl || `${langCode}:${text.toLowerCase()}`;
    if (!audioCache.has(key)) {
        const audio = new Audio();
        audio.referrerPolicy = "no-referrer";
        audio.src = getAudioUrl(text, langCode, customUrl);
        audio.preload = "auto";
        audioCache.set(key, audio);
    }
}

function speakSystemFallback(text, langCode, doneCallback) {
    if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = langCode === 'ru' ? 'ru-RU' : 'en-US';
        utterance.rate = 0.9;
        utterance.onend = doneCallback;
        utterance.onerror = doneCallback;
        window.speechSynthesis.speak(utterance);
        setTimeout(doneCallback, 3500);
    } else {
        doneCallback();
    }
}

function speakText(text, langCode, customUrl, onFinishedCallback) {
    if (!text || text === '—') {
        if (onFinishedCallback) onFinishedCallback();
        return;
    }

    let finished = false;
    const done = () => {
        if (!finished) {
            finished = true;
            if (onFinishedCallback) onFinishedCallback();
        }
    };

    const key = customUrl || `${langCode}:${text.toLowerCase()}`;
    let audio = audioCache.get(key);

    if (!audio) {
        audio = new Audio();
        audio.referrerPolicy = "no-referrer";
        audio.src = getAudioUrl(text, langCode, customUrl);
        audioCache.set(key, audio);
    } else {
        audio.currentTime = 0;
    }

    activeAudio = audio;

    const networkTimeout = setTimeout(() => {
        if (!finished && audio.paused) {
            audio.pause();
            audioCache.delete(key);
            speakSystemFallback(text, langCode, done);
        }
    }, 2200);

    audio.onplaying = () => clearTimeout(networkTimeout);
    audio.onended = () => {
        clearTimeout(networkTimeout);
        done();
    };
    audio.onerror = () => {
        clearTimeout(networkTimeout);
        audioCache.delete(key);
        speakSystemFallback(text, langCode, done);
    };

    audio.play().catch(() => {
        clearTimeout(networkTimeout);
        speakSystemFallback(text, langCode, done);
    });
}

function testAudio() {
    preloadAudio("Облачный тренажёр готов к работе", "ru");
    speakText("Cloud trainer is ready", "en", null, () => {
        setTimeout(() => {
            speakText("Облачный тренажёр готов к работе", "ru", null);
        }, 300);
    });
}

// --- ЛОГИКА ТРЕНИРОВКИ ---
function startTraining() {
    let words = [];
    if (currentFolder === "ALL_FOLDERS") {
        Object.keys(foldersMap).forEach(key => {
            if (key !== FAVORITE_FOLDER_NAME) {
                words = words.concat(foldersMap[key]);
            }
        });
        words = Array.from(new Set(words.map(w => w.id))).map(id => words.find(w => w.id === id));
    } else {
        words = foldersMap[currentFolder] || [];
    }

    if (words.length === 0) {
        alert("В выбранном разделе нет слов для тренировки!");
        return;
    }

    trainingQueue = [...words];
    const shuffleCheck = document.getElementById('shuffle-check');
    if (shuffleCheck && shuffleCheck.checked) {
        trainingQueue.sort(() => Math.random() - 0.5);
    }

    currentIndex = 0;
    isTraining = true;

    const directionSelect = document.getElementById('direction-select');
    const direction = directionSelect ? directionSelect.value : 'en-ru';
    
    const dirBadge = document.getElementById('direction-badge');
    if (dirBadge) dirBadge.textContent = direction === 'en-ru' ? 'EN ➔ RU' : 'RU ➔ EN';
    
    const folderTitle = document.getElementById('active-folder-title');
    if (folderTitle) {
        folderTitle.textContent = currentFolder === "ALL_FOLDERS" ? "📚 Все папки (Микс)" : currentFolder;
    }

    const setupScreen = document.getElementById('setup-screen');
    const trainingScreen = document.getElementById('training-screen');
    if (setupScreen) setupScreen.classList.add('hidden');
    if (trainingScreen) trainingScreen.classList.remove('hidden');

    runStep();
}

function runStep() {
    if (!isTraining) return;
    clearTimers();

    const modeSelect = document.getElementById('mode-select');
    const mode = modeSelect ? modeSelect.value : 'once';
    
    if (currentIndex >= trainingQueue.length) {
        if (mode === 'loop') {
            currentIndex = 0;
            const shuffleCheck = document.getElementById('shuffle-check');
            if (shuffleCheck && shuffleCheck.checked) {
                trainingQueue.sort(() => Math.random() - 0.5);
            }
        } else {
            alert("Тренировка завершена! Все слова пройдены.");
            stopTraining();
            return;
        }
    }

    const item = trainingQueue[currentIndex];
    const directionSelect = document.getElementById('direction-select');
    const direction = directionSelect ? directionSelect.value : 'en-ru';
    
    const hideAnswerCheck = document.getElementById('hide-answer-check');
    const hideAnswer = hideAnswerCheck ? hideAnswerCheck.checked : true;
    
    const delaySelect = document.getElementById('delay-select');
    const delaySec = delaySelect ? parseInt(delaySelect.value, 10) : 5;

    // Получаем независимый выбор голосов для каждого языка
    const enVoice = getEnglishVoiceType();
    const ruVoice = getRussianVoiceType();

    const promptText = direction === 'en-ru' ? item.en : (item.ru || item.en);
    const promptLang = direction === 'en-ru' ? 'en' : 'ru';
    
    const answerText = direction === 'en-ru' ? (item.ru || '—') : item.en;
    const answerLang = direction === 'en-ru' ? 'ru' : 'en';

    let promptUrl = '';
    let answerUrl = '';

    // Подстановка аудио с учетом раздельного выбора голосов и индивидуальных галочек
    if (direction === 'en-ru') {
        promptUrl = resolveVoiceUrl(item, 'en', enVoice);
        answerUrl = resolveVoiceUrl(item, 'ru', ruVoice);
    } else {
        promptUrl = resolveVoiceUrl(item, 'ru', ruVoice);
        answerUrl = resolveVoiceUrl(item, 'en', enVoice);
    }
    setTimeout(() => preloadAudio(answerText, answerLang, answerUrl), 400);

    const progressCounter = document.getElementById('progress-counter');
    if (progressCounter) progressCounter.textContent = `${currentIndex + 1} / ${trainingQueue.length}`;
    
    const statusBadge = document.getElementById('status-badge');
    if (statusBadge) {
        statusBadge.textContent = "1. Слушайте слово...";
        statusBadge.className = "text-xs font-semibold px-3 py-1 rounded-full bg-emerald-200 text-emerald-900";
    }
    
    const promptWord = document.getElementById('prompt-word');
    if (promptWord) promptWord.textContent = promptText;
    
    const answerEl = document.getElementById('answer-word');
    if (answerEl) {
        answerEl.textContent = answerText;
        if (hideAnswer) {
            answerEl.classList.add('blur-sm', 'select-none', 'opacity-40');
        } else {
            answerEl.classList.remove('blur-sm', 'select-none', 'opacity-40');
        }
    }

    const timerLabel = document.getElementById('timer-label');
    const timerSeconds = document.getElementById('timer-seconds');
    const timerBar = document.getElementById('timer-bar');
    
    if (timerLabel) timerLabel.textContent = "Перевод прозвучит через:";
    if (timerSeconds) timerSeconds.textContent = `${delaySec} с`;
    if (timerBar) timerBar.style.width = '100%';

    speakText(promptText, promptLang, promptUrl, () => {
        if (!isTraining) return;
        startThinkTimer(delaySec, answerText, answerLang, answerUrl);
    });
}

function startThinkTimer(seconds, answerText, answerLang, answerUrl) {
    const statusBadge = document.getElementById('status-badge');
    if (statusBadge) {
        statusBadge.textContent = "2. Вспомните перевод...";
        statusBadge.className = "text-xs font-semibold px-3 py-1 rounded-full bg-amber-200 text-amber-800";
    }

    const totalMs = seconds * 1000;
    const startTime = Date.now();

    countdownInterval = setInterval(() => {
        const elapsed = Date.now() - startTime;
        const remaining = Math.max(0, totalMs - elapsed);
        const percent = (remaining / totalMs) * 100;

        const timerBar = document.getElementById('timer-bar');
        const timerSeconds = document.getElementById('timer-seconds');
        
        if (timerBar) timerBar.style.width = `${percent}%`;
        if (timerSeconds) timerSeconds.textContent = `${Math.ceil(remaining / 1000)} с`;

        if (remaining <= 0) {
            clearInterval(countdownInterval);
            revealAndSpeakAnswer(answerText, answerLang, answerUrl);
        }
    }, 100);
}

function revealAndSpeakAnswer(answerText, answerLang, answerUrl) {
    if (!isTraining) return;

    const statusBadge = document.getElementById('status-badge');
    if (statusBadge) {
        statusBadge.textContent = "3. Правильный перевод:";
        statusBadge.className = "text-xs font-semibold px-3 py-1 rounded-full bg-emerald-200 text-emerald-800";
    }
    
    const timerLabel = document.getElementById('timer-label');
    const timerSeconds = document.getElementById('timer-seconds');
    if (timerLabel) timerLabel.textContent = "Следующее слово...";
    if (timerSeconds) timerSeconds.textContent = "";

    const answerEl = document.getElementById('answer-word');
    if (answerEl) answerEl.classList.remove('blur-sm', 'select-none', 'opacity-40');

    speakText(answerText, answerLang, answerUrl, () => {
        if (!isTraining) return;
        nextStepTimeout = setTimeout(() => {
            currentIndex++;
            runStep();
        }, 1500);
    });
}

function repeatCurrentWord() {
    if (!isTraining) return;
    runStep();
}

function skipToNext() {
    if (!isTraining) return;
    clearTimers();
    currentIndex++;
    runStep();
}

function clearTimers() {
    if (countdownInterval) clearInterval(countdownInterval);
    if (nextStepTimeout) clearTimeout(nextStepTimeout);
    if (activeAudio) activeAudio.pause();
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function stopTraining() {
    isTraining = false;
    clearTimers();
    const trainingScreen = document.getElementById('training-screen');
    const setupScreen = document.getElementById('setup-screen');
    if (trainingScreen) trainingScreen.classList.add('hidden');
    if (setupScreen) setupScreen.classList.remove('hidden');
}

// --- СОХРАНЕНИЕ И ВОССТАНОВЛЕНИЕ НАСТРОЕК ---
function saveUserSettings() {
    const folderSelect = document.getElementById('folder-select');
    const voiceEnSelect = document.getElementById('voiceEnSelect');
    const voiceRuSelect = document.getElementById('voiceRuSelect');
    const directionSelect = document.getElementById('direction-select');
    const delaySelect = document.getElementById('delay-select');
    const modeSelect = document.getElementById('mode-select');
    const shuffleCheck = document.getElementById('shuffle-check');
    const hideAnswerCheck = document.getElementById('hide-answer-check');

    if (folderSelect) localStorage.setItem('user_folder', folderSelect.value);
    if (voiceEnSelect) localStorage.setItem('user_en_voice', voiceEnSelect.value);
    if (voiceRuSelect) localStorage.setItem('user_ru_voice', voiceRuSelect.value);
    if (directionSelect) localStorage.setItem('user_direction', directionSelect.value);
    if (delaySelect) localStorage.setItem('user_delay', delaySelect.value);
    if (modeSelect) localStorage.setItem('user_mode', modeSelect.value);
    if (shuffleCheck) localStorage.setItem('user_shuffle', shuffleCheck.checked);
    if (hideAnswerCheck) localStorage.setItem('user_hide_answer', hideAnswerCheck.checked);
}

function loadUserSettings() {
    ensureCustomVoiceOptions();
    try {
        if (localStorage.getItem('user_folder')) {
            const el = document.getElementById('folder-select');
            if (el) {
                el.value = localStorage.getItem('user_folder');
                currentFolder = el.value;
                renderUI();
            }
        }
        if (localStorage.getItem('user_en_voice')) {
            const el = document.getElementById('voiceEnSelect');
            if (el) el.value = localStorage.getItem('user_en_voice');
        }
        if (localStorage.getItem('user_ru_voice')) {
            const el = document.getElementById('voiceRuSelect');
            if (el) el.value = localStorage.getItem('user_ru_voice');
        }
        if (localStorage.getItem('user_direction')) {
            const el = document.getElementById('direction-select');
            if (el) el.value = localStorage.getItem('user_direction');
        }
        if (localStorage.getItem('user_delay')) {
            const el = document.getElementById('delay-select');
            if (el) el.value = localStorage.getItem('user_delay');
        }
        if (localStorage.getItem('user_mode')) {
            const el = document.getElementById('mode-select');
            if (el) el.value = localStorage.getItem('user_mode');
        }
        if (localStorage.getItem('user_shuffle') !== null) {
            const el = document.getElementById('shuffle-check');
            if (el) el.checked = localStorage.getItem('user_shuffle') === 'true';
        }
        if (localStorage.getItem('user_hide_answer') !== null) {
            const el = document.getElementById('hide-answer-check');
            if (el) el.checked = localStorage.getItem('user_hide_answer') === 'true';
        }
    } catch (e) {
        console.error("Ошибка загрузки настроек:", e);
    }
}

// Автоматически сохранять настройки при изменениях в интерфейсе
document.addEventListener('change', (event) => {
    if (['folder-select', 'voiceEnSelect', 'voiceRuSelect', 'direction-select', 'delay-select', 'mode-select', 'shuffle-check', 'hide-answer-check'].includes(event.target.id)) {
        saveUserSettings();
    }
});

// --- ЗАПУСК ---
initApp();