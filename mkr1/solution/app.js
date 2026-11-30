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
        return tasks.map((t, index) => {
            let duration = Math.max(5, Math.round(Number(t.duration_minutes) || 30));
            const timeType = t.time_type === 'fixed' && t.start_time ? 'fixed' : 'flexible';
            const startTime = timeType === 'fixed' ? String(t.start_time) : null;
            let endTime = null;

            if (timeType === 'fixed') {
                const startMins = this.toMinutes(startTime);
                const parsedEndMins = t.end_time ? this.toMinutes(String(t.end_time)) : 0;
                const parsedDur = parsedEndMins - startMins;

                if (parsedDur > 0 && !(parsedDur === 30 && duration > 30)) {
                    duration = parsedDur;
                }
                endTime = this.formatTime(startMins + duration);
            }

            let completed = Math.max(0, Math.min(duration, Math.round(Number(t.completed_minutes) || 0)));
            let status = t.status === 'completed' ? 'completed' : 'pending';
            if (status === 'completed') {
                completed = duration;
            } else if (completed >= duration) {
                status = 'completed';
            }

            return {
                ...t,
                id: t.id || `t${index + 1}`,
                title: String(t.title || 'Без назви').trim(),
                duration_minutes: duration,
                completed_minutes: completed,
                duration_is_estimated: Boolean(t.duration_is_estimated),
                priority: ['high', 'medium', 'low'].includes(t.priority) ? t.priority : 'medium',
                time_type: timeType,
                start_time: startTime,
                end_time: endTime,
                splittable: timeType === 'fixed' ? false : (t.splittable !== false),
                status: status
            };
        });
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

const SHORT_SYSTEM_PROMPT =
    'Ти NLU-парсер для планувальника дня. Онови список задач за повідомленням користувача та поверни лише валідний JSON.';

function getSystemPrompt() {
    return SHORT_SYSTEM_PROMPT;
}

function formatModelTasks(tasks) {
    return (tasks || []).map(t => ({
        id: t.id,
        title: t.title,
        duration_minutes: t.duration_minutes,
        completed_minutes: t.completed_minutes || 0,
        time_type: t.time_type,
        start_time: t.start_time || null,
        end_time: t.end_time || null,
        splittable: Boolean(t.splittable),
        status: t.status || 'pending'
    }));
}

function buildNluUserMessage(currentTasks, userText) {
    const currentTime = new Date().toLocaleTimeString('uk-UA', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    });
    const tasksJson = JSON.stringify(formatModelTasks(currentTasks));
    return `Поточний час: ${currentTime}\nПоточні задачі: ${tasksJson}\nПовідомлення: ${userText}`;
}

function stripThinkBlocks(text) {
    return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function extractJson(text) {
    if (!text) throw new Error('Модель повернула порожню відповідь.');

    let cleanText = stripThinkBlocks(text)
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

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

async function askOllama(promptText, isJson = true, temp = 0, systemPromptOverride = null) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 45000);
    try {
        const bodyObj = {
            model: $('modelName').value.trim(),
            messages: [
                { role: 'system', content: systemPromptOverride || getSystemPrompt() },
                { role: 'user', content: promptText }
            ],
            stream: false,
            think: false,
            options: {
                temperature: temp,
                num_ctx: 2048,
                num_predict: 1024
            }
        };

        if (isJson) {
            bodyObj.format = 'json';
        }

        const response = await fetch($('apiUrl').value.trim(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(bodyObj)
        });

        if (!response.ok) throw new Error(`Помилка сервера Ollama (${response.status}).`);
        const data = await response.json();
        const content = data.message?.content ?? data.choices?.[0]?.message?.content;

        return isJson ? extractJson(content) : stripThinkBlocks(content);
    } catch (err) {
        if (err.name === 'AbortError') throw new Error('Таймаут відповіді від Ollama (45 с).');
        if (err instanceof TypeError) throw new Error('Не вдалося підключитися до Ollama. Перевірте сервер.');
        throw err;
    } finally {
        clearTimeout(timeoutId);
    }
}

function mentionsTaskInText(taskTitle, text) {
    const lowerText = String(text || '').toLowerCase();
    const words = String(taskTitle || '').toLowerCase().split(/\s+/).filter(w => w.length >= 4);
    return words.some(word => {
        const stemLen = Math.max(4, Math.min(word.length - 2, 7));
        return lowerText.includes(word.slice(0, stemLen));
    });
}

function mergeCompletedMinutes(oldTask, newTask, replanInput) {
    const oldCompleted = oldTask.completed_minutes || 0;
    const newCompleted = newTask.completed_minutes || 0;
    const mergedDuration = Math.max(oldTask.duration_minutes, newTask.duration_minutes);

    if (oldTask.status === 'completed' || newTask.status === 'completed') {
        return mergedDuration;
    }

    const hasCompletionIntent = /виконан|зроблен|виконал|зробил|попрацювал|пройшл|готов/i.test(replanInput);
    const isTotalOverride = /загалом|всього|усього/i.test(replanInput);

    if (
        oldCompleted > 0 &&
        newCompleted > 0 &&
        hasCompletionIntent &&
        !isTotalOverride &&
        (newCompleted !== oldCompleted || mentionsTaskInText(oldTask.title, replanInput))
    ) {
        return Math.min(mergedDuration, oldCompleted + newCompleted);
    }

    return Math.min(mergedDuration, Math.max(oldCompleted, newCompleted));
}

function buildScheduleAnalysis(schedule, tasks, settings, isReplan) {
    const facts = [];
    const periodNames = { morning: 'ранок (до 12:00)', afternoon: 'день (12:00–17:00)', evening: 'вечір (після 17:00)' };
    const periodLimits = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, 1440] };

    const highSlots = schedule.timeline.filter(s => s.type === 'task' && s.priority === 'high' && !s.isCompleted);
    if (highSlots.length > 0 && periodLimits[settings.productivePeriod]) {
        const [pStart, pEnd] = periodLimits[settings.productivePeriod];
        const inPeak = highSlots.some(s => s.startMins >= pStart && s.startMins < pEnd);
        facts.push(
            inPeak
                ? `Пріоритетні задачі (${highSlots[0].title}) заплановані на продуктивний період (${periodNames[settings.productivePeriod]}).`
                : `Пріоритетні задачі (${highSlots[0].title}) стоять поза обраним продуктивним періодом (${periodNames[settings.productivePeriod]}).`
        );
    }

    if (schedule.deferred.length > 0) {
        const deferredTitles = schedule.deferred.map(t => `"${t.title}"`).join(', ');
        facts.push(`У графік не вмістилися: ${deferredTitles}.`);
    }

    const activeLeft = tasks.filter(t => t.status !== 'completed').length;
    facts.push(isReplan ? `Після оновлення залишилося активних задач: ${activeLeft}.` : 'Розклад щойно сформовано на весь день.');

    return facts.join(' ');
}

async function handleGenerate(isReplan) {
    hideError();
    const input = isReplan ? $('replanInput').value.trim() : $('tasksInput').value.trim();
    if (!input) return showError(isReplan ? 'Опишіть, що змінилося у планах.' : 'Опишіть свої плани на день.');

    try {
        setLoading(true, isReplan ? 'AI аналізує зміни...' : 'AI розпізнає задачі...');
        const currentTasksForModel = isReplan ? plannerState.tasks : [];
        const parsingPrompt = buildNluUserMessage(currentTasksForModel, input);

        const parsed = await askOllama(parsingPrompt, true, 0);
        if (!parsed || !Array.isArray(parsed.tasks)) throw new Error('Помилка структури від моделі.');

        const newTasksRaw = PlannerEngine.validateTasks(parsed.tasks);

        if (isReplan) {
            plannerState.tasks = newTasksRaw.map(newTask => {
                const oldTask = plannerState.tasks.find(t =>
                    t.id === newTask.id || t.title.toLowerCase() === newTask.title.toLowerCase()
                );

                if (oldTask) {
                    const mergedDuration = Math.max(oldTask.duration_minutes, newTask.duration_minutes);
                    const mergedCompleted = mergeCompletedMinutes(oldTask, newTask, input);
                    const isDone = oldTask.status === 'completed'
                        || newTask.status === 'completed'
                        || mergedCompleted >= mergedDuration;

                    return {
                        ...newTask,
                        id: oldTask.id,
                        priority: oldTask.priority || newTask.priority,
                        duration_minutes: mergedDuration,
                        completed_minutes: isDone ? mergedDuration : mergedCompleted,
                        status: isDone ? 'completed' : 'pending'
                    };
                }

                return newTask;
            });
        } else {
            plannerState.tasks = newTasksRaw;
            plannerState.completedTaskIds = [];
        }

        plannerState.completedTaskIds = plannerState.tasks
            .filter(t => t.status === 'completed' || t.completed_minutes >= t.duration_minutes)
            .map(t => t.id);

        plannerState.settings = getSettings();
        currentSchedule = PlannerEngine.buildSchedule(plannerState.tasks, plannerState.settings);

        setLoading(true, 'AI формує пораду щодо навантаження...');
        const analysisContext = buildScheduleAnalysis(currentSchedule, plannerState.tasks, plannerState.settings, isReplan);

        const adviceSystemPrompt = `Ти — експерт з тайм-менеджменту. Твоя мета — дати коротку (1-2 речення) практичну пораду щодо розкладу.

ПРАВИЛА:
1. Відповідай ВИКЛЮЧНО грамотною, природною українською мовою без русизмів.
2. Спирайся на передані факти аналізу графіка, без привітань та форматування markdown.
3. Не хвали за виконання плану, якщо в аналізі вказано, що розклад щойно сформовано.

ПРИКЛАДИ ВІДПОВІДЕЙ:
- "Пріоритетні задачі вдало поставлені на ваш продуктивний час. Увечері залишається вільний резерв, який варто присвятити відпочинку."
- "День дуже насичений, а частина справ не вмістилася в графік. Обов'язково робіть перерви між блоками та перенесіть другорядні задачі на завтра."`;

        const adviceUserPrompt = `Статистика дня:
- Заплановано роботи: ${formatDuration(currentSchedule.totalWork)}
- Заплановано відпочинку: ${currentSchedule.totalBreak} хвилин
- Залишилося вільного часу: ${formatDuration(currentSchedule.freeMinutes)}
- Статус навантаження: ${currentSchedule.loadLevel}
- Аналіз графіка: ${analysisContext}

Дай коротку пораду щодо цього дня.`;

        try {
            plannerState.advice = await askOllama(adviceUserPrompt, false, 0.4, adviceSystemPrompt);
        } catch (adviceError) {
            console.warn('Не вдалося згенерувати пораду:', adviceError);
            plannerState.advice = '';
        }

        renderSchedule();
        saveToStorage();
        if (isReplan) $('replanInput').value = '';

    } catch (error) {
        console.error('Помилка генерації:', error);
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
        task.completed_minutes = Math.min(
            task.duration_minutes,
            (task.completed_minutes || 0) + minutesDone
        );

        if (task.completed_minutes >= task.duration_minutes) {
            task.status = 'completed';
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
            `Подія "${invalidFixedTask.title}" (${invalidFixedTask.start_time}) виходить за межі вашого активного дня (${plannerState.settings.wakeTime} – ${PlannerEngine.formatTime(strictEndMins)} з урахуванням резерву ${plannerState.settings.reserveMinutes} хв).\n\nЗмініть час події або налаштування дня.`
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