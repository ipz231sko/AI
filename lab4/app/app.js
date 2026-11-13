'use strict';

const STORAGE_KEY = 'ai_day_planner_state_v2';
let plannerState = {
    tasks: [],
    completedTaskIds: [],
    settings: {},
    advice: '',
    lastUpdated: null
};
let currentSchedule = null;

const $ = (id) => document.getElementById(id);

const PlannerEngine = {
    validateTasks(tasks) {
        if (!Array.isArray(tasks)) return [];
        return tasks.map((t, index) => ({
            ...t,
            id: t.id || `task_${Date.now()}_${index}`,
            title: String(t.title || 'Без назви').trim(),
            duration_minutes: Math.max(5, Math.round(Number(t.duration_minutes) || 30)),
            completed_minutes: Number(t.completed_minutes) || 0,
            duration_is_estimated: Boolean(t.duration_is_estimated),
            priority: ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium',
            time_type: t.time_type === 'fixed' ? 'fixed' : 'flexible',
            start_time: t.start_time || null,
            end_time: t.end_time || null,
            splittable: t.time_type === 'fixed' ? false : (t.splittable !== false),
            status: t.status || 'pending'
        }));
    },

    toMinutes(timeStr) {
        if (!timeStr || typeof timeStr !== 'string') return 0;
        const [h, m] = timeStr.split(':').map(Number);
        return (h || 0) * 60 + (m || 0);
    },

    formatTime(mins) {
        const h = Math.floor(mins / 60) % 24;
        const m = Math.floor(mins % 60);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    },

    buildSchedule(tasks, settings, completedIds) {
        let activeTasks = tasks.filter(t => t.duration_minutes > 0);
        let scheduledTimeTracker = {};
        
        const wake = this.toMinutes(settings.wakeTime || '08:00');
        const sleep = this.toMinutes(settings.sleepTime || '23:00');
        const reserve = Number(settings.reserveMinutes) || 0;
        const endOfDay = Math.max(wake + 60, sleep - reserve);

        let timeline = [];
        let deferred = [];
        let totalWork = 0;
        let totalBreak = 0;

        const fixed = activeTasks
            .filter(t => t.time_type === 'fixed' && t.start_time)
            .sort((a, b) => this.toMinutes(a.start_time) - this.toMinutes(b.start_time));

        fixed.forEach(t => {
            const s = this.toMinutes(t.start_time);
            let dur = t.duration_minutes;
            if (t.end_time) {
                const parsedDur = this.toMinutes(t.end_time) - s;
                if (parsedDur > 0) dur = parsedDur;
            }

            scheduledTimeTracker[t.id] = (scheduledTimeTracker[t.id] || 0) + dur;
            let isCompleted = scheduledTimeTracker[t.id] <= (t.completed_minutes || 0);

            timeline.push({ 
                type: 'fixed',
                taskId: t.id,
                title: t.title,
                estimated: t.duration_is_estimated,
                startMins: s,
                endMins: s + dur,
                duration: dur,
                isCompleted: isCompleted,
                startLabel: this.formatTime(s),
                endLabel: this.formatTime(s + dur)
            });
            totalWork += dur;
        });

        let freeBlocks = [];
        let current = wake;
        timeline.sort((a, b) => a.startMins - b.startMins).forEach(slot => {
            if (slot.startMins > current && current < endOfDay) {
                freeBlocks.push({ start: current, end: Math.min(slot.startMins, endOfDay) });
            }
            current = Math.max(current, slot.endMins);
        });
        if (current < endOfDay) {
            freeBlocks.push({ start: current, end: endOfDay });
        }

        const weight = { high: 1, medium: 2, low: 3 };
        
        let maxChunkSize = 60;
        let currentBreakDur = 15;
        
        if (settings.energyLevel === 'low') {
            maxChunkSize = 45;
            currentBreakDur = 25;
        } else if (settings.energyLevel === 'high') {
            maxChunkSize = 90;
            currentBreakDur = 10;
        }

        const flex = activeTasks
            .filter(t => t.time_type !== 'fixed')
            .sort((a, b) => (weight[a.priority] || 2) - (weight[b.priority] || 2));

        flex.forEach(task => {
            let rem = task.duration_minutes;
            
            for (let i = 0; i < freeBlocks.length && rem > 0; i++) {
                let block = freeBlocks[i];
                
                while (rem > 0 && (block.end - block.start) > 0) {
                    let blockDur = block.end - block.start;
                    
                    const chunkLimit = task.splittable ? maxChunkSize : rem; 
                    
                    if (!task.splittable && blockDur < rem) break;

                    let toSched = Math.min(rem, chunkLimit, blockDur);
                    if (toSched <= 0) break;

                    let currentTrackedTime = scheduledTimeTracker[task.id] || 0;
                    scheduledTimeTracker[task.id] = currentTrackedTime + toSched;

                    let isCompleted = (currentTrackedTime + toSched) <= (task.completed_minutes || 0);

                    timeline.push({
                        type: 'task',
                        taskId: task.id,
                        title: task.title,
                        priority: task.priority,
                        estimated: task.duration_is_estimated,
                        startMins: block.start,
                        endMins: block.start + toSched,
                        duration: toSched,
                        isCompleted: isCompleted,
                        startLabel: this.formatTime(block.start),
                        endLabel: this.formatTime(block.start + toSched)
                    });
                    
                    totalWork += toSched;
                    rem -= toSched;
                    block.start += toSched;
                    
                    const breakDur = currentBreakDur; 
                    if (rem > 0) {
                        if (block.end - block.start >= breakDur) {
                            timeline.push({ 
                                type: 'break',
                                title: 'Перерва на відпочинок',
                                startMins: block.start,
                                endMins: block.start + breakDur,
                                duration: breakDur,
                                startLabel: this.formatTime(block.start),
                                endLabel: this.formatTime(block.start + breakDur)
                            });
                            totalBreak += breakDur;
                            block.start += breakDur;
                        } else {
                            break; 
                        }
                    }
                }
            }

            if (rem > 0) {
                deferred.push({ ...task, remaining_minutes: rem });
            }
        });

        timeline.sort((a, b) => a.startMins - b.startMins);
        const endTime = timeline.length ? timeline[timeline.length - 1].endLabel : this.formatTime(wake);
        const availableSpan = Math.max(1, endOfDay - wake);
        const freeMinutes = Math.max(0, availableSpan - totalWork - totalBreak);
        const utilization = Math.min(100, Math.round((totalWork / availableSpan) * 100));

        return { 
            timeline,
            totalWork,
            totalBreak,
            endTime,
            loadLevel: (totalWork > 480 || utilization > 85) ? 'Високе' : 'Нормальне',
            utilization,
            freeMinutes,
            deferred
        };
    }
};

window.addEventListener('DOMContentLoaded', () => {
    restoreFromStorage();
    checkOllamaStatus();
});

async function checkOllamaStatus() {
    try {
        const response = await fetch('http://localhost:11434/', { method: 'GET' });
        if (!response.ok) throw new Error('Ollama unavailable');
        $('statusDot').className = 'dot online';
        $('statusText').textContent = 'Ollama доступна';
    } catch {
        $('statusDot').className = 'dot offline';
        $('statusText').textContent = 'Ollama не знайдена · запустіть сервер';
    }
}

function loadExample() {
    $('wakeTime').value = '08:00';
    $('sleepTime').value = '23:00';
    $('productivePeriod').value = 'morning';
    $('energyLevel').value = 'normal';
    $('reserveMinutes').value = '30';
    $('tasksInput').value = 'О 10:00 у мене пара до 11:30. Потрібно зробити лабораторну з ШІ (приблизно 2 години, високий пріоритет), прибрати кімнату (45 хвилин) і сходити в магазин (40 хвилин).';
}

function showError(message) {
    const banner = $('errorBanner');
    banner.textContent = message;
    banner.style.display = 'block';
}

function hideError() {
    $('errorBanner').style.display = 'none';
}

function getSettings() {
    return {
        wakeTime: $('wakeTime').value || '08:00',
        sleepTime: $('sleepTime').value || '23:00',
        productivePeriod: $('productivePeriod').value,
        energyLevel: $('energyLevel').value,
        reserveMinutes: Number($('reserveMinutes').value || 0)
    };
}

function getSystemPrompt() {
    const currentTime = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    
    return `Ти — NLU-парсер для застосунку AI Day Planner. Ти НЕ складаєш розклад. Ти лише перетворюєш текст на JSON.

Поточний системний час: ${currentTime}. Використовуй це, якщо користувач вказує відносний час (напр. "через годину").

ПОВЕРТАЙ ЛИШЕ JSON такого формату:
{
  "tasks": [
    {"id": "task_1", "title": "Назва", "duration_minutes": 60, "completed_minutes": 0, "duration_is_estimated": false, "priority": "high|medium|low", "time_type": "fixed|flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}
  ],
  "advice": "Коротка порада щодо навантаження"
}

ПРАВИЛА:
1. time_type="fixed" — ТІЛЬКИ якщо користувач явно вказав точний час цифрами (напр. "о 10:00") АБО словами (напр. "з шостої до восьмої вечора", "о другій дня"). Для таких подій обов'язково конвертуй час у формат "HH:MM" (24-годинний формат) та вкажи start_time і end_time.
2. time_type="flexible" — якщо користувач використав загальні слова "вранці", "ввечері", "вдень", або не вказав час взагалі. start_time та end_time мають бути null. УВАГА: Саме по собі слово "зустріч" чи "міт" НЕ робить задачу fixed, якщо для неї не вказано точний час!
3. splittable=true для великих гнучких задач. Фіксовані події (time_type="fixed") не діляться (splittable=false).
4. Якщо користувач каже "додай задачу" — створи новий об'єкт з новим ID.
5. ПОВНЕ ВИКОНАННЯ: Якщо при переплануванні користувач каже, що задача ВИКОНАНА або ЗРОБЛЕНА (наприклад, "Я виконала прибирання"), суворо ЗАБОРОНЕНО її видаляти! Залиш задачу в масиві та зміни "status" на "completed".
6. ЧАСТКОВЕ ВИКОНАННЯ: Якщо користувач вказує, що виконав лише ЧАСТИНУ задачі (наприклад, "Я виконала 2 години лаби"), переведи цей час у хвилини і запиши в поле "completed_minutes" (наприклад, 120). Суворо ЗАБОРОНЕНО зменшувати "duration_minutes" та змінювати "time_type" на "fixed". Статус залишається "pending".
7. СКАСУВАННЯ ТА ВИДАЛЕННЯ: Якщо користувач прямо вказує, що задача СКАСОВУЄТЬСЯ або її потрібно ВИДАЛИТИ (наприклад, "Зустріч з подругою скасовується") — ОБОВ'ЯЗКОВО ПОВНІСТЮ ВИДАЛИ об'єкт цієї задачі з масиву "tasks". Вона не повинна повертатися у фінальному JSON.
8. Зберігай ID незмінених задач, які користувач передав у поточному стані.
9. ТРИВАЛІСТЬ ЗА ЗАМОВЧУВАННЯМ: Якщо користувач не вказав тривалість для задачі, ОБОВ'ЯЗКОВО встановлюй duration_minutes: 30. Заборонено вигадувати велику тривалість (наприклад, 120 хвилин), якщо про це не сказано в тексті.

ПРИКЛАДИ:
Користувач: "Вигуляти собаку вранці та ввечері, а о 8:00 міт на 2 години. Зустріч з шостої до восьмої вечора. Обід о другій дня."
Відповідь: {"tasks": [{"id": "t1", "title": "Міт", "duration_minutes": 120, "completed_minutes": 0, "time_type": "fixed", "start_time": "08:00", "end_time": "10:00", "splittable": false, "status": "pending"}, {"id": "t2", "title": "Вигуляти собаку (ранок)", "duration_minutes": 30, "completed_minutes": 0, "time_type": "flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}, {"id": "t3", "title": "Вигуляти собаку (вечір)", "duration_minutes": 30, "completed_minutes": 0, "time_type": "flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}, {"id": "t4", "title": "Зустріч", "duration_minutes": 120, "completed_minutes": 0, "time_type": "fixed", "start_time": "18:00", "end_time": "20:00", "splittable": false, "status": "pending"}, {"id": "t5", "title": "Обід", "duration_minutes": 60, "completed_minutes": 0, "time_type": "fixed", "start_time": "14:00", "end_time": "15:00", "splittable": false, "status": "pending"}], "advice": ""}

Користувач: "Вчити програмування 4 години"
Відповідь: {"tasks": [{"id": "t6", "title": "Вчити програмування", "duration_minutes": 240, "completed_minutes": 0, "time_type": "flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}], "advice": ""}

Користувач: "Додай завдання зустріч з командою"
Відповідь: {"tasks": [{"id": "t7", "title": "Зустріч з командою", "duration_minutes": 30, "completed_minutes": 0, "time_type": "flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}], "advice": ""}

Користувач: "Я вже виконала міт"
Відповідь: {"tasks": [{"id": "t1", "title": "Міт", "duration_minutes": 120, "completed_minutes": 120, "time_type": "fixed", "start_time": "08:00", "end_time": "10:00", "splittable": false, "status": "completed"}], "advice": ""}

Користувач: "Я вже виконала 2 години лабораторної"
Відповідь: {"tasks": [{"id": "t8", "title": "Виконати лабораторну роботу", "duration_minutes": 360, "completed_minutes": 120, "time_type": "flexible", "start_time": null, "end_time": null, "splittable": true, "status": "pending"}], "advice": ""}

Користувач: "Зустріч скасовано"
Відповідь: {"tasks": [], "advice": "Розклад оновлено. Звільнився додатковий час."}
`;
}

function extractJson(text) {
    if (!text) throw new Error('Модель повернула порожню відповідь.');
    
    let cleanText = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    
    try {
        return JSON.parse(cleanText);
    } catch (e) {
        const first = cleanText.indexOf('{');
        const last = cleanText.lastIndexOf('}');
        
        if (first >= 0 && last >= first) {
            try {
                return JSON.parse(cleanText.substring(first, last + 1));
            } catch (err) {
                throw new Error('Не вдалося розпізнати структуру JSON у відповіді.');
            }
        }
        throw new Error('Модель не повернула коректний JSON.');
    }
}

async function askOllama(promptText, isJson = true, temp = 0.1, systemPromptOverride = null) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);
    try {
        const bodyObj = {
            model: $('modelName').value.trim(),
            messages: [
                { role: 'system', content: systemPromptOverride || getSystemPrompt() },
                { role: 'user', content: promptText }
            ],
            temperature: temp,
            max_tokens: 1800,
            options: { num_ctx: 4096 }
        };

        if (isJson) {
            bodyObj.response_format = { type: "json_object" };
        }

        const response = await fetch($('apiUrl').value.trim(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(bodyObj)
        });

        if (!response.ok) throw new Error('Помилка сервера Ollama.');
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;

        return isJson ? extractJson(content) : String(content).trim();
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('Таймаут відповіді від Ollama (45 с).');
        if (err instanceof TypeError) throw new Error('Не вдалося підключитися до Ollama. Перевірте сервер.');
        throw err;
    } finally {
        clearTimeout(timeoutId);
    }
}

async function handleGenerate(isReplan) {
    hideError();
    const input = isReplan ? $('replanInput').value.trim() : $('tasksInput').value.trim();
    if (!input) return showError(isReplan ? 'Опишіть, що змінилося у планах.' : 'Опишіть свої плани на день.');

    try {
        setLoading(true, isReplan ? 'AI аналізує зміни...' : 'AI розпізнає задачі...');
        let parsingPrompt = isReplan 
            ? `Поточний список задач:\n${JSON.stringify(plannerState.tasks)}\n\nЗМІНИВШИЙСЯ ТЕКСТ:\n${input}\n\nОнови масив. Якщо щось виконано/скасовано — видали з масиву.`
            : `Параметри: ${JSON.stringify(getSettings())}\n\nТекст:\n${input}`;

        const parsed = await askOllama(parsingPrompt, true, 0.1);
        if (!parsed || !Array.isArray(parsed.tasks)) throw new Error("Помилка структури від моделі.");

        const newTasksRaw = PlannerEngine.validateTasks(parsed.tasks);

        plannerState.tasks = newTasksRaw.map(newTask => {
            const oldTask = plannerState.tasks.find(t => 
                t.id === newTask.id || t.title.toLowerCase() === newTask.title.toLowerCase()
            );
            
            if (oldTask) {
                return {
                    ...newTask,
                    id: oldTask.id,
                    
                    duration_minutes: Math.max(oldTask.duration_minutes, newTask.duration_minutes),
                    
                    completed_minutes: Math.max(oldTask.completed_minutes || 0, newTask.completed_minutes || 0),
                    
                    status: (oldTask.status === 'completed' || plannerState.completedTaskIds.includes(oldTask.id)) 
                        ? 'completed' 
                        : newTask.status
                };
            }
            
            return newTask;
        });

        const existingIds = new Set(plannerState.tasks.map(t => t.id));
        plannerState.completedTaskIds = plannerState.completedTaskIds.filter(id => existingIds.has(id));

        plannerState.settings = getSettings();
        currentSchedule = PlannerEngine.buildSchedule(plannerState.tasks, plannerState.settings, plannerState.completedTaskIds);

        setLoading(true, 'AI формує пораду щодо навантаження...');
        
        const adviceSystemPrompt = `Ти — експерт з тайм-менеджменту. Твоя мета — дати коротку (1-2 речення) дружню пораду щодо розкладу. 

ПРАВИЛА:
1. Відповідай ВИКЛЮЧНО грамотною, природною українською мовою. 
2. Жодних русизмів (використовуй "цікаві", а не "інтересні", "перерви", а не "перервали").
3. Пиши лаконічно, без форматування markdown.

ПРИКЛАДИ ВІДПОВІДЕЙ:
- "Чудовий план! У вас залишилося достатньо вільного часу, який варто присвятити відпочинку або улюбленому хобі. Не забувайте робити короткі перерви між завданнями."
- "Ваш день виглядає дуже насиченим. Обов'язково пийте воду та робіть розминку між робочими блоками, щоб уникнути перевтоми."
- "Частина завдань не помістилася в графік. Рекомендую перенести їх на завтра, щоб зберегти баланс між роботою та відпочинком."`;
        
        const adviceUserPrompt = `Ось статистика мого дня:
- Заплановано роботи: ${formatDuration(currentSchedule.totalWork)}
- Заплановано відпочинку: ${currentSchedule.totalBreak} хвилин
- Залишилося вільного часу: ${formatDuration(currentSchedule.freeMinutes)}
- Статус навантаження: ${currentSchedule.loadLevel}
- Задач, що не влазять у графік: ${currentSchedule.deferred.length}

Дай коротку пораду щодо цього дня.`;

        plannerState.advice = await askOllama(adviceUserPrompt, false, 0.4, adviceSystemPrompt);
        
        renderSchedule();
        saveToStorage();
        if (isReplan) $('replanInput').value = '';
        
    } catch (error) {
        console.error("Помилка генерації:", error);
        showError(error.message);
    } finally {
        setLoading(false);
    }
}

function setLoading(loading, message = '') {
    const loader = $('loader');
    if (loader) loader.style.display = loading ? 'flex' : 'none';
    
    if (loading && $('loaderText')) {
        $('loaderText').textContent = message;
    }
    
    if ($('generateBtn')) $('generateBtn').disabled = loading;
    
    if ($('replanBtn')) {
        $('replanBtn').disabled = loading || !plannerState.tasks || plannerState.tasks.length === 0;
    }
}

function markPartialCompletion(taskId, minutesDone) {
    const task = plannerState.tasks.find(t => t.id === taskId);
    if (task) {
        task.completed_minutes = (task.completed_minutes || 0) + minutesDone;
        
        if (task.completed_minutes >= task.duration_minutes) {
            if (!plannerState.completedTaskIds.includes(taskId)) {
                plannerState.completedTaskIds.push(taskId);
            }
        }
        plannerState.lastUpdated = new Date().toISOString();
        renderSchedule();
        saveToStorage();
    }
}

function formatDuration(minutes) {
    const h = Math.floor(minutes / 60);
    const m = Math.floor(minutes % 60);
    
    if (h > 0 && m > 0) return `${h} год ${m} хв`;
    if (h > 0) return `${h} год`;
    return `${m} хв`;
}

function renderSchedule() {
    if (!plannerState.tasks || plannerState.tasks.length === 0) {
        if ($('emptyState')) $('emptyState').style.display = 'block';
        if ($('resultContainer')) $('resultContainer').style.display = 'none';
        if ($('replanBtn')) $('replanBtn').disabled = true;
        return;
    }

    plannerState.settings = getSettings();

    const wakeMins = PlannerEngine.toMinutes(plannerState.settings.wakeTime);
    const sleepMins = PlannerEngine.toMinutes(plannerState.settings.sleepTime);
    const reserveMins = Number(plannerState.settings.reserveMinutes) || 0;
    const strictEndMins = sleepMins - reserveMins;

    const invalidFixedTask = plannerState.tasks.find(t => {
        if (t.time_type === 'fixed' && t.start_time) {
            const startMins = PlannerEngine.toMinutes(t.start_time);
            
            let endMins = startMins + t.duration_minutes;
            if (t.end_time) {
                const parsedDur = PlannerEngine.toMinutes(t.end_time) - startMins;
                if (parsedDur > 0) endMins = startMins + parsedDur;
            }

            return startMins < wakeMins || endMins > strictEndMins;
        }
        return false;
    });

    if (invalidFixedTask) {
        showErrorModal(
            'Помилка логіки розкладу',
            `Подія "${invalidFixedTask.title}" запланована на ${invalidFixedTask.start_time}, але ваш робочий день з урахуванням резерву (${plannerState.settings.reserveMinutes} хв) закінчується о ${PlannerEngine.formatTime(strictEndMins)}.\n\nЗмініть час події або зменште резерв вільного часу.`
        );
        if (typeof setLoading === 'function') setLoading(false);
        return; 
    }

    const fixedTasks = plannerState.tasks
        .filter(t => t.time_type === 'fixed' && t.start_time)
        .map(t => {
            const startMins = PlannerEngine.toMinutes(t.start_time);
            let endMins = startMins + t.duration_minutes;
            if (t.end_time) {
                const parsedDur = PlannerEngine.toMinutes(t.end_time) - startMins;
                if (parsedDur > 0) endMins = startMins + parsedDur;
            }
            return { ...t, startMins, endMins };
        })
        .sort((a, b) => a.startMins - b.startMins);

    let conflictingTaskPair = null;
    for (let i = 1; i < fixedTasks.length; i++) {

        if (fixedTasks[i].startMins < fixedTasks[i - 1].endMins) {
            conflictingTaskPair = [fixedTasks[i - 1], fixedTasks[i]];
            break;
        }
    }

    if (conflictingTaskPair) {
        const t1 = conflictingTaskPair[0];
        const t2 = conflictingTaskPair[1];
        showErrorModal(
            'Конфлікт розкладу!',
            `Виявлено накладання двох фіксованих подій у часі:\n\n1. "${t1.title}" (${PlannerEngine.formatTime(t1.startMins)} - ${PlannerEngine.formatTime(t1.endMins)})\n2. "${t2.title}" (${PlannerEngine.formatTime(t2.startMins)} - ${PlannerEngine.formatTime(t2.endMins)})\n\nНеможливо бути у двох місцях одночасно. Виправте час у запиті.`
        );
        if (typeof setLoading === 'function') setLoading(false);
        return;
    }

    currentSchedule = PlannerEngine.buildSchedule(plannerState.tasks, plannerState.settings, plannerState.completedTaskIds);
    
    if ($('emptyState')) $('emptyState').style.display = 'none';
    if ($('resultContainer')) $('resultContainer').style.display = 'block';
    if ($('replanBtn')) $('replanBtn').disabled = false;
    
    if ($('statScheduled')) $('statScheduled').textContent = formatDuration(currentSchedule.totalWork);
    if ($('statBreaks')) $('statBreaks').textContent = `${currentSchedule.totalBreak} хв`;
    if ($('statFree')) $('statFree').textContent = formatDuration(currentSchedule.freeMinutes);

    if ($('loadSummary')) {
        $('loadSummary').textContent = `Навантаження: ${currentSchedule.loadLevel} · Зайнято ${currentSchedule.utilization}% часу · Вільно ${formatDuration(currentSchedule.freeMinutes)}`;
    }

    const total = plannerState.tasks.length;
    const completed = plannerState.completedTaskIds.length;
    
    if ($('progressText') && $('progressFill')) {
        $('progressText').textContent = `${completed} з ${total}`;
        $('progressFill').style.width = `${total ? (completed / total) * 100 : 0}%`;
    }
    
    renderTimeline(currentSchedule.timeline);
    renderDeferred(currentSchedule.deferred);
    renderAdvice(plannerState.advice, currentSchedule);
}

function renderTimeline(slots) {
    const root = $('timelineList');
    if (!root) return;

    root.replaceChildren();

    if (!slots || !slots.length) {
        const p = document.createElement('p');
        p.className = 'no-slots';
        p.textContent = 'На цей день не залишилося активних задач.';
        root.appendChild(p);
        return;
    }

    const priorityNames = { high: 'Високий', medium: 'Середній', low: 'Низький' };
    
    const seenTaskIds = new Set();

    slots.forEach(slot => {
        const card = document.createElement('article');
        const typeClass = slot.type === 'break' ? 'is-break' : (slot.type === 'fixed' ? 'is-fixed' : `priority-${slot.priority || 'medium'}`);
        card.className = `slot ${typeClass}`;

        if (slot.isCompleted) {
            card.classList.add('task-completed');
        }
        
        const left = document.createElement('div');
        left.className = 'slot-left';

        const time = document.createElement('span');
        time.className = 'slot-time';
        time.textContent = `${slot.startLabel} – ${slot.endLabel}`;

        const details = document.createElement('div');
        details.className = 'slot-details';
        
        const title = document.createElement('div');
        title.className = 'slot-title';
        title.textContent = slot.title;
        details.appendChild(title);

        if (slot.estimated) {
            const est = document.createElement('span');
            est.className = 'small-note';
            est.textContent = 'Орієнтовна тривалість';
            details.appendChild(est);
        }

        left.append(time, details);
        
        const meta = document.createElement('div');
        meta.className = 'slot-meta';

        const durBadge = document.createElement('span');
        durBadge.className = 'badge badge-dur';
        durBadge.textContent = `${slot.duration} хв`;
        meta.appendChild(durBadge);
        
        if (slot.type === 'task' || slot.type === 'fixed') {
            const typeBadge = document.createElement('span');
            if (slot.type === 'fixed') {
                typeBadge.className = 'badge badge-fixed';
                typeBadge.textContent = 'Фіксована подія';
            } else {
                typeBadge.className = `badge badge-${slot.priority || 'medium'}`;
                typeBadge.textContent = priorityNames[slot.priority] || 'Середній';
            }
            meta.appendChild(typeBadge);

            if (!slot.isCompleted) {

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'complete-btn';
                btn.textContent = 'Виконано';
            
                if (seenTaskIds.has(slot.taskId)) {
                    btn.disabled = true;
                    btn.title = 'Спочатку виконайте попередню частину цього завдання';
                    btn.style.opacity = '0.45';
                    btn.style.cursor = 'not-allowed';
                } else {
                    seenTaskIds.add(slot.taskId);
                    btn.addEventListener('click', () => markPartialCompletion(slot.taskId, slot.duration));
                }
            
                meta.appendChild(btn);
            }
        } else {
            const bBadge = document.createElement('span');
            bBadge.className = 'badge badge-break';
            bBadge.textContent = 'Відпочинок';
            meta.appendChild(bBadge);
        }
        
        card.append(left, meta);
        root.appendChild(card);
    });
}

function renderDeferred(tasks) {
    const box = $('deferredBox');
    const root = $('deferredList');
    
    if (!box || !root) return;

    root.replaceChildren();
    
    if (!tasks || tasks.length === 0) {
        box.style.display = 'none';
        return;
    }
    
    box.style.display = 'block';
    
    tasks.forEach(t => {
        const div = document.createElement('div');
        div.className = 'deferred-item';
        
        const title = document.createElement('strong');
        title.textContent = t.title;
        
        const info = document.createElement('span');
        info.textContent = `Залишок: ${formatDuration(t.remaining_minutes)}`;
        
        div.append(title, info);
        root.appendChild(div);
    });
}

function renderAdvice(advice, schedule) {
    const box = $('adviceBox');
    const textNode = $('adviceText');
    
    if (!box || !textNode) return;
    
    if (advice && advice.trim().length > 0) {
        textNode.textContent = advice;
        box.style.display = 'block';
    } else {
        box.style.display = 'none';
    }
}

function saveToStorage() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(plannerState));
}

function restoreFromStorage() {
    try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (!saved) return;
        
        const data = JSON.parse(saved);
        
        if (Array.isArray(data.tasks) && data.tasks.length > 0) {
            plannerState = {
                tasks: PlannerEngine.validateTasks(data.tasks),
                completedTaskIds: Array.isArray(data.completedTaskIds) ? data.completedTaskIds : [],
                settings: data.settings || {},
                advice: String(data.advice || ''),
                lastUpdated: data.lastUpdated || null
            };
            
            const s = plannerState.settings;
            if (s.wakeTime && $('wakeTime')) $('wakeTime').value = s.wakeTime;
            if (s.sleepTime && $('sleepTime')) $('sleepTime').value = s.sleepTime;
            if (s.productivePeriod && $('productivePeriod')) $('productivePeriod').value = s.productivePeriod;
            if (s.energyLevel && $('energyLevel')) $('energyLevel').value = s.energyLevel;
            if (s.reserveMinutes !== undefined && $('reserveMinutes')) $('reserveMinutes').value = String(s.reserveMinutes);
            
            renderSchedule();
        }
    } catch (e) {
        console.warn('Помилка відновлення стану з localStorage:', e);
        localStorage.removeItem(STORAGE_KEY);
    }
}

function clearSchedule() {
    localStorage.removeItem(STORAGE_KEY);
    plannerState = { tasks: [], completedTaskIds: [], settings: {}, advice: '', lastUpdated: null };
    currentSchedule = null;
    
    if ($('resultContainer')) $('resultContainer').style.display = 'none';
    if ($('emptyState')) $('emptyState').style.display = 'block';
    if ($('replanBtn')) $('replanBtn').disabled = true;
    
    if ($('tasksInput')) $('tasksInput').value = '';
    if ($('replanInput')) $('replanInput').value = '';
    
    hideError();
}
function showErrorModal(title, message) {
    let overlay = document.getElementById('customErrorModal');
    
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'customErrorModal';
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-box">
                <div class="modal-title" id="modalTitle"></div>
                <div class="modal-message" id="modalMessage"></div>
                <button class="modal-close-btn" onclick="document.getElementById('customErrorModal').classList.remove('active')">Зрозуміло</button>
            </div>
        `;
        document.body.appendChild(overlay);
    }
    
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalMessage').textContent = message;
    overlay.classList.add('active');
}