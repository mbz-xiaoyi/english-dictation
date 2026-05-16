/* ============================================
   英语听写练习 - 核心应用逻辑
   ============================================ */

// ===== 全局状态 =====
const state = {
  stage: 'junior',       // primary | junior | senior
  grade: 'grade7',       // grade3~grade12
  unit: 'all',           // 'all' or unit id
  mode: 'dictation',     // dictation | sentence | cloze | quick | speak | wrong | hearChoose
  words: [],             // 当前练习单词列表
  currentIndex: 0,
  totalCount: 10,
  played: false,         // 当前单词是否已播放过
  blindMode: true,
  speed: 0.85,
  accent: 'en-US',
  showGrid: true,
  // 统计
  sessionCorrect: 0,
  sessionWrong: 0,
  // 跟读
  recognition: null,
  isRecording: false,
};

// ===== DOM 引用缓存 =====
const $ = id => document.getElementById(id);
const dom = {};

// ===== 工具函数 =====
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function showToast(msg, type = 'info') {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast ${type}`;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = 'toast hidden'; }, 2000);
}

// ===== 存储管理 =====
const Storage = {
  key: 'eng_dictation_data',
  _cache: null,
  _dirty: true,

  load() {
    if (!this._dirty && this._cache) return this._cache;
    try {
      this._cache = JSON.parse(localStorage.getItem(this.key)) || this.defaults();
    } catch (e) { this._cache = this.defaults(); }
    this._dirty = false;
    return this._cache;
  },

  defaults() {
    return {
      wrongWords: [],     // { w, p, m, wrongCount, firstWrong, lastWrong, nextReview, stage, grade }
      history: [],        // { date, total, correct, stage, grade }
      settings: { blindMode: true, speed: 0.85, accent: 'en-US', showGrid: true, count: 10 }
    };
  },

  save(data) {
    this._cache = data;
    this._dirty = true;
    try {
      localStorage.setItem(this.key, JSON.stringify(data));
    } catch (e) {
      showToast('存储空间不足，请导出或清空错词本', 'error');
    }
  },

  getWrongWords() { return this.load().wrongWords; },

  addWrongWord(word, stage, grade) {
    const data = this.load();
    const exist = data.wrongWords.find(w => w.w === word.w);
    const now = Date.now();
    if (exist) {
      exist.wrongCount++;
      exist.lastWrong = now;
      exist.nextReview = now + this._reviewInterval(exist.wrongCount);
    } else {
      data.wrongWords.push({
        ...word,
        stage,
        grade,
        wrongCount: 1,
        firstWrong: now,
        lastWrong: now,
        nextReview: now + this._reviewInterval(1),
      });
    }
    this.save(data);
  },

  removeWrongWord(word) {
    const data = this.load();
    data.wrongWords = data.wrongWords.filter(w => w.w !== word.w);
    this.save(data);
  },

  clearWrongWords() {
    const data = this.load();
    data.wrongWords = [];
    this.save(data);
  },

  addHistory(total, correct, stage, grade) {
    const data = this.load();
    data.history.push({ date: Date.now(), total, correct, stage, grade });
    if (data.history.length > 200) data.history = data.history.slice(-200);
    this.save(data);
  },

  getSettings() {
    const s = this.load().settings;
    Object.assign(state, { blindMode: s.blindMode, speed: s.speed, accent: s.accent, showGrid: s.showGrid, totalCount: s.count });
    return s;
  },

  saveSettings(s) {
    const data = this.load();
    Object.assign(data.settings, s);
    this.save(data);
  },

  getStats() {
    const data = this.load();
    const total = data.history.reduce((s, h) => s + h.total, 0);
    const correct = data.history.reduce((s, h) => s + h.correct, 0);
    return { total, correct, accuracy: total > 0 ? Math.round(correct / total * 100) : 0 };
  },

  _reviewInterval(times) {
    const intervals = [1, 3, 7, 14, 30]; // 天
    const days = intervals[Math.min(times - 1, intervals.length - 1)];
    return days * 24 * 60 * 60 * 1000;
  },

  // 单元进度追踪
  _unitKey(stage, grade, unitId) {
    return `${stage}:${grade}:${unitId}`;
  },

  getUnitProgress(stage, grade, unitId) {
    const data = this.load();
    if (!data.unitProgress) data.unitProgress = {};
    const key = this._unitKey(stage, grade, unitId);
    return data.unitProgress[key] || [];
  },

  markWordDone(stage, grade, unitId, word) {
    const data = this.load();
    if (!data.unitProgress) data.unitProgress = {};
    const key = this._unitKey(stage, grade, unitId);
    if (!data.unitProgress[key]) data.unitProgress[key] = [];
    if (!data.unitProgress[key].includes(word)) {
      data.unitProgress[key].push(word);
    }
    this.save(data);
  },

  getUnitTotal(stage, grade, unitId) {
    const stageData = WORD_DATA[stage];
    if (!stageData) return 0;
    const gradeData = stageData.grades[grade];
    if (!gradeData || !gradeData.units) return 0;
    const unit = gradeData.units.find(u => u.id === unitId);
    return unit ? unit.words.length : 0;
  }
};

// 多标签页缓存同步：当其他标签修改 localStorage 时使本地缓存失效
window.addEventListener('storage', e => {
  if (e.key === Storage.key) {
    Storage._dirty = true;
  }
});

// ===== TTS 引擎 =====
const TTS = {
  voicesLoaded: false,
  voices: [],

  loadVoices() {
    this.voices = speechSynthesis.getVoices();
    if (this.voices.length > 0) {
      this.voicesLoaded = true;
      return;
    }
    // 部分安卓 WebView 需要延迟加载
    return new Promise(resolve => {
      speechSynthesis.onvoiceschanged = () => {
        this.voices = speechSynthesis.getVoices();
        this.voicesLoaded = true;
        resolve();
      };
      // 超时兜底
      setTimeout(() => {
        this.voices = speechSynthesis.getVoices();
        if (this.voices.length > 0) { this.voicesLoaded = true; }
        resolve();
      }, 2000);
    });
  },

  get voice() {
    // 优先本地引擎 + 匹配口音
    const exact = this.voices.find(v => v.lang === state.accent && v.localService);
    if (exact) return exact;
    const similar = this.voices.find(v => v.lang.startsWith(state.accent.split('-')[0]) && v.localService);
    if (similar) return similar;
    const anyEn = this.voices.find(v => v.lang.startsWith('en'));
    if (anyEn) return anyEn;
    return this.voices[0] || null;
  },

  speak(text, rate = null) {
    if (!this.voicesLoaded) {
      showToast('语音引擎加载中，请稍后再点一次', 'info');
      return null;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const v = this.voice;
      if (v) u.voice = v;
      u.rate = rate !== null ? rate : state.speed;
      u.pitch = 1.0;
      u.volume = 1.0;
      u.onerror = () => {
        showToast('发音失败，请重试', 'error');
      };
      window.speechSynthesis.speak(u);
      return u;
    } catch (e) {
      showToast('当前设备不支持语音朗读', 'error');
      return null;
    }
  },

  speakWord(word) {
    return this.speak(word);
  },

  speakSentence(sentence) {
    return this.speak(sentence, state.speed * 0.85);
  },

  cancel() {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
};

// ===== 手写画布 =====
const HandCanvas = {
  canvas: null,
  ctx: null,
  strokes: [],
  currentStroke: [],
  isDrawing: false,
  penColor: '#1c1c1e',
  penSize: 3,

  init() {
    this.canvas = $('handCanvas');
    this.ctx = this.canvas.getContext('2d');
    this.resize();
    this.bindEvents();
  },

  resize() {
    const wrapper = $('canvasWrapper');
    const rect = wrapper.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.round(rect.width);
    const cssH = Math.round(rect.height);
    if (this._lastCssW === cssW && this._lastCssH === cssH && this._lastDpr === dpr) {
      return;
    }
    this._lastCssW = cssW;
    this._lastCssH = cssH;
    this._lastDpr = dpr;
    this.canvas.width = cssW * dpr;
    this.canvas.height = cssH * dpr;
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(dpr, dpr);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.redraw();
  },

  bindEvents() {
    this.canvas.addEventListener('pointerdown', e => {
      this.isDrawing = true;
      this.currentStroke = [];
      this._rect = this.canvas.getBoundingClientRect();
      const p = { x: e.clientX - this._rect.left, y: e.clientY - this._rect.top, pressure: e.pressure || 0.5, color: this.penColor, size: this.penSize };
      this.currentStroke.push(p);
      this.ctx.beginPath();
      this.ctx.strokeStyle = p.color;
      this.ctx.lineWidth = Math.max(1, p.pressure * p.size * 2);
      this.ctx.moveTo(p.x, p.y);
      // 画一个小点
      this.ctx.lineTo(p.x + 0.5, p.y + 0.5);
      this.ctx.stroke();
    });

    this.canvas.addEventListener('pointermove', e => {
      if (!this.isDrawing) return;
      e.preventDefault();
      const rect = this._rect || this.canvas.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top, pressure: e.pressure || 0.5, color: this.penColor, size: this.penSize };
      this.currentStroke.push(p);
      this.ctx.strokeStyle = p.color;
      this.ctx.lineWidth = Math.max(1, p.pressure * p.size * 2);
      this.ctx.lineTo(p.x, p.y);
      this.ctx.stroke();
    });

    this.canvas.addEventListener('pointerup', () => {
      if (!this.isDrawing) return;
      this.isDrawing = false;
      this._rect = null;
      if (this.currentStroke.length > 0) {
        this.strokes.push([...this.currentStroke]);
      }
      this.ctx.closePath();
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (this.isDrawing) {
        this.isDrawing = false;
        this._rect = null;
        if (this.currentStroke.length > 0) {
          this.strokes.push([...this.currentStroke]);
        }
      }
    });

    window.addEventListener('resize', () => this.resize());
  },

  redraw() {
    if (!this.ctx) return;
    const w = this.canvas.width / (window.devicePixelRatio || 1);
    const h = this.canvas.height / (window.devicePixelRatio || 1);
    this.ctx.clearRect(0, 0, w, h);
    for (const stroke of this.strokes) {
      if (stroke.length === 0) continue;
      this.ctx.beginPath();
      for (let i = 0; i < stroke.length; i++) {
        const p = stroke[i];
        this.ctx.strokeStyle = p.color || this.penColor;
        this.ctx.lineWidth = Math.max(1, p.pressure * (p.size || this.penSize) * 2);
        if (i === 0) this.ctx.moveTo(p.x, p.y);
        else this.ctx.lineTo(p.x, p.y);
      }
      this.ctx.stroke();
    }
  },

  clear() {
    this.strokes = [];
    this.currentStroke = [];
    const w = this.canvas.width / (window.devicePixelRatio || 1);
    const h = this.canvas.height / (window.devicePixelRatio || 1);
    this.ctx.clearRect(0, 0, w, h);
  },

  undo() {
    this.strokes.pop();
    this.redraw();
  },

  setColor(color) {
    this.penColor = color;
  },

  setSize(size) {
    this.penSize = parseInt(size);
  }
};

// ===== 听写模式（核心） =====
const DictationMode = {
  wordList: [],
  index: 0,
  correct: 0,
  wrong: 0,

  start() {
    this.wordList = this._pickWords();
    this.index = 0;
    this.correct = 0;
    this.wrong = 0;
    state.played = false;
    this._showWord();
    $('dictProgressBar').style.width = '0%';
    $('dictProgressText').textContent = `0 / ${this.wordList.length}`;
  },

  _pickWords() {
    const stageData = WORD_DATA[state.stage];
    if (!stageData) return [];
    const gradeData = stageData.grades[state.grade];
    if (!gradeData) return [];
    let words;
    if (gradeData.units && state.unit && state.unit !== 'all') {
      const unit = gradeData.units.find(u => u.id === state.unit);
      if (!unit) return [];
      // 优先未练过的词，练过的放后面
      const doneSet = new Set(Storage.getUnitProgress(state.stage, state.grade, state.unit));
      const undone = unit.words.filter(w => !doneSet.has(w.w));
      const done = unit.words.filter(w => doneSet.has(w.w));
      words = shuffle([...undone, ...shuffle(done)]);
    } else {
      words = shuffle([...gradeData.words]);
    }
    if (state.totalCount > 0 && words.length > state.totalCount) {
      words = words.slice(0, state.totalCount);
    }
    return words;
  },

  _showWord() {
    if (this.index >= this.wordList.length) {
      this._finish();
      return;
    }
    state.played = false;
    HandCanvas.clear();
    $('textInput').value = '';
    $('textInput').className = '';
    $('answerCard').style.display = 'none';
    $('btnReveal').style.display = 'inline-flex';
    $('btnCorrect').style.display = 'none';
    $('btnWrong').style.display = 'none';
    $('btnNext').style.display = 'none';
    $('btnPlay').className = 'play-btn';
    $('playCount').textContent = '点击播放发音';
    $('btnPlay').style.display = '';

    const word = this.wordList[this.index];
    if (!state.blindMode) {
      // 非盲听模式直接显示
      this._revealAnswer();
    }

    const pct = Math.round(this.index / this.wordList.length * 100);
    $('dictProgressBar').style.width = pct + '%';
    $('dictProgressText').textContent = `${this.index} / ${this.wordList.length}`;
  },

  _revealAnswer() {
    const word = this.wordList[this.index];
    $('answerWord').textContent = word.w;
    $('answerPhonetic').textContent = word.p;
    $('answerSyllable').textContent = word.s || '';
    $('answerEtymology').textContent = word.e || '';
    $('answerEtymology').style.display = word.e ? '' : 'none';
    $('answerMeaning').textContent = word.m;
    if (word.x) {
      $('answerExample').innerHTML = word.x + (word.xc ? `<span class="example-cn">${word.xc}</span>` : '');
      $('answerExample').style.display = '';
    } else {
      $('answerExample').style.display = 'none';
    }
    $('answerCard').style.display = '';
    $('btnReveal').style.display = 'none';
    $('btnCorrect').style.display = 'inline-flex';
    $('btnWrong').style.display = 'inline-flex';
    $('btnPlay').style.display = 'none';
    $('playCount').textContent = '请自行比对答案';
  },

  _mark(correct) {
    const word = this.wordList[this.index];
    if (correct) {
      this.correct++;
      // 记录单元进度
      if (state.unit && state.unit !== 'all') {
        Storage.markWordDone(state.stage, state.grade, state.unit, word.w);
      }
    } else {
      this.wrong++;
      Storage.addWrongWord(word, state.stage, state.grade);
    }
    $('btnCorrect').style.display = 'none';
    $('btnWrong').style.display = 'none';
    $('btnNext').style.display = 'inline-flex';
    // 刷新单元栏进度
    renderUnitBar();
    updateHeaderBadge();
  },

  _next() {
    this.index++;
    this._showWord();
  },

  _finish() {
    const total = this.wordList.length;
    const accuracy = total > 0 ? Math.round(this.correct / total * 100) : 0;
    Storage.addHistory(total, this.correct, state.stage, state.grade);
    showToast(`练习完成！正确 ${this.correct}/${total}，正确率 ${accuracy}%`, accuracy >= 80 ? 'success' : 'info');

    $('answerCard').style.display = '';
    $('answerWord').textContent = accuracy >= 80 ? '🎉 很棒！' : '💪 继续加油！';
    $('answerPhonetic').textContent = '';
    $('answerSyllable').textContent = '';
    $('answerEtymology').style.display = 'none';
    $('answerMeaning').textContent = `正确 ${this.correct} / ${total}，正确率 ${accuracy}%`;
    $('answerExample').style.display = 'none';
    $('btnReveal').style.display = 'none';
    $('btnCorrect').style.display = 'none';
    $('btnWrong').style.display = 'none';
    $('btnNext').style.display = 'inline-flex';
    $('btnNext').textContent = '🔄 再来一组';
    $('btnPlay').style.display = 'none';
    $('playCount').textContent = '';
    $('dictProgressBar').style.width = '100%';
    $('dictProgressText').textContent = `${total} / ${total}`;
    state.played = true;
  },

  playTimes: 0,

  play() {
    if (this.index >= this.wordList.length) return;
    const word = this.wordList[this.index];
    TTS.cancel();
    this.playTimes = 1;
    const u = TTS.speakWord(word.w);
    if (!u) {
      $('btnPlay').className = 'play-btn';
      $('playCount').textContent = '发音失败，请重试';
      return;
    }
    $('btnPlay').className = 'play-btn playing';
    $('playCount').textContent = '正在朗读...（已播放 1 次）';
    u.onend = () => {
      $('btnPlay').className = 'play-btn';
      $('playCount').textContent = '已播放 1 次 — 写出你听到的单词';
      state.played = true;
    };
  },

  replay() {
    if (this.index >= this.wordList.length) return;
    const word = this.wordList[this.index];
    this.playTimes++;
    TTS.cancel();
    $('btnPlay').className = 'play-btn playing';
    $('playCount').textContent = `正在朗读...（已播放 ${this.playTimes} 次）`;
    const u = TTS.speakWord(word.w);
    if (!u) {
      $('btnPlay').className = 'play-btn';
      $('playCount').textContent = '发音失败，请重试';
      return;
    }
    u.onend = () => {
      $('btnPlay').className = 'play-btn';
      $('playCount').textContent = `已播放 ${this.playTimes} 次 — 写出你听到的单词`;
    };
  }
};

// ===== 句子听写模式 =====
const SentenceMode = {
  sentences: [
    { en: "Hello, nice to meet you.", zh: "你好，很高兴认识你。" },
    { en: "My name is Li Hua.", zh: "我的名字叫李华。" },
    { en: "What's your telephone number?", zh: "你的电话号码是多少？" },
    { en: "This is my family photo.", zh: "这是我的家庭照片。" },
    { en: "Where is the library?", zh: "图书馆在哪里？" },
    { en: "My favourite subject is English.", zh: "我最喜欢的科目是英语。" },
    { en: "Can you play the guitar?", zh: "你会弹吉他吗？" },
    { en: "What time do you usually get up?", zh: "你通常几点起床？" },
    { en: "How do you get to school every day?", zh: "你每天怎样去学校？" },
    { en: "Don't run in the hallways.", zh: "不要在走廊里跑。" },
    { en: "I like pandas because they are cute.", zh: "我喜欢熊猫因为它们很可爱。" },
    { en: "It's sunny and warm today.", zh: "今天天气晴朗温暖。" },
    { en: "Is there a post office near here?", zh: "这附近有邮局吗？" },
    { en: "What does your brother look like?", zh: "你哥哥长什么样？" },
    { en: "I'd like some noodles please.", zh: "我想要一些面条。" },
    { en: "How was your school trip last week?", zh: "上周你的学校旅行怎么样？" },
    { en: "What did you do last weekend?", zh: "你上周末做了什么？" },
    { en: "We need to protect the animals.", zh: "我们需要保护动物。" },
    { en: "Eating healthy food is important.", zh: "吃健康的食物很重要。" },
    { en: "Could you please tell me the way to the hospital?", zh: "你能告诉我去医院的路吗？" },
    { en: "She is good at playing the piano.", zh: "她擅长弹钢琴。" },
    { en: "There are many rules in our school.", zh: "我们学校有很多规则。" },
    { en: "It takes me about twenty minutes to walk to school.", zh: "步行到学校花我大约二十分钟。" },
    { en: "Remember to bring your homework tomorrow.", zh: "记得明天带你的作业。" },
    { en: "I want to be a teacher when I grow up.", zh: "我长大后想当老师。" },
    { en: "The weather is getting warmer in spring.", zh: "春天天气变得越来越暖和。" },
    { en: "Would you like to join our club?", zh: "你想加入我们社团吗？" },
    { en: "He has short black hair and wears glasses.", zh: "他有黑色的短发，戴着眼镜。" },
    { en: "Let's go to the zoo this Sunday.", zh: "我们这周日去动物园吧。" },
    { en: "I had a wonderful time at the party.", zh: "我在聚会上玩得很开心。" },
    { en: "Could you speak more slowly please?", zh: "你能说慢一点吗？" },
    { en: "The book is more interesting than the movie.", zh: "这本书比电影更有趣。" },
    { en: "She practiced basketball every day last summer.", zh: "她去年夏天每天练习篮球。" },
    { en: "What an exciting basketball game it was!", zh: "多么激动人心的一场篮球赛啊！" },
    { en: "Thank you for helping me with my English.", zh: "谢谢你帮助我学英语。" },
    { en: "Do you know the boy who is standing under the tree?", zh: "你认识站在树下的那个男孩吗？" },
    { en: "The harder you work, the luckier you will be.", zh: "你越努力，就会越幸运。" },
  ],
  index: 0,
  list: [],

  start() {
    this.list = shuffle(this.sentences).slice(0, 10);
    this.index = 0;
    this._show();
  },

  _show() {
    if (this.index >= this.list.length) {
      showToast('句子听写完成！', 'success');
      $('sentenceAnswer').style.display = '';
      $('sentenceAnswerText').textContent = '🎉 本轮句子听写完成！';
      $('sentenceAnswerMeaning').textContent = '';
      return;
    }
    $('sentenceInput').value = '';
    $('sentenceAnswer').style.display = 'none';
    $('sentencePlayCount').textContent = '点击播放句子';
    $('btnSentencePlay').className = 'play-btn';
  },

  play() {
    const s = this.list[this.index];
    TTS.cancel();
    $('btnSentencePlay').className = 'play-btn playing';
    $('sentencePlayCount').textContent = '正在朗读句子...';
    const u = TTS.speakSentence(s.en);
    if (!u) {
      $('btnSentencePlay').className = 'play-btn';
      $('sentencePlayCount').textContent = '发音失败，请重试';
      return;
    }
    u.onend = () => {
      $('btnSentencePlay').className = 'play-btn';
      $('sentencePlayCount').textContent = '已播放，请写出你听到的句子';
    };
  },

  reveal() {
    const s = this.list[this.index];
    $('sentenceAnswer').style.display = '';
    $('sentenceAnswerText').textContent = s.en;
    $('sentenceAnswerMeaning').textContent = s.zh;
    const input = $('sentenceInput').value.trim().toLowerCase();
    const target = s.en.trim().toLowerCase();
    if (input && input === target) {
      $('sentenceInput').className = 'correct';
    } else if (input) {
      $('sentenceInput').className = 'wrong';
    }
  },

  next() {
    this.index++;
    $('sentenceInput').className = '';
    this._show();
  }
};

// ===== 挖空填空模式 =====
const ClozeMode = {
  wordList: [],
  index: 0,
  current: null,

  _pickWords() {
    const stageData = WORD_DATA[state.stage];
    if (!stageData) return [];
    const gradeData = stageData.grades[state.grade];
    if (!gradeData) return [];
    let words;
    if (gradeData.units && state.unit && state.unit !== 'all') {
      const unit = gradeData.units.find(u => u.id === state.unit);
      words = unit ? [...unit.words] : [...gradeData.words];
    } else {
      words = [...gradeData.words];
    }
    return shuffle(words).slice(0, 15);
  },

  start() {
    this.wordList = this._pickWords();
    this.index = 0;
    this._show();
  },

  _show() {
    if (this.index >= this.wordList.length) {
      showToast('挖空填空完成！', 'success');
      $('clozeDisplay').textContent = '🎉 全部完成！';
      $('clozeMeaning').textContent = '';
      return;
    }
    const word = this.wordList[this.index];
    this.current = word;
    $('clozeInput').value = '';
    $('clozeInput').className = '';
    $('clozeMeaning').textContent = word.m;
    $('clozePlayCount').textContent = '点击播放发音';
    $('btnClozePlay').className = 'play-btn';

    // 随机挖空1~2个字母位置
    const w = word.w;
    const blankCount = w.length <= 3 ? 1 : Math.min(2, Math.floor(w.length / 2));
    const indices = shuffle([...Array(w.length).keys()]).slice(0, blankCount);
    let display = '';
    for (let i = 0; i < w.length; i++) {
      display += indices.includes(i) ? '_' : w[i];
    }
    $('clozeDisplay').textContent = display;
  },

  play() {
    if (!this.current) return;
    TTS.cancel();
    $('btnClozePlay').className = 'play-btn playing';
    $('clozePlayCount').textContent = '正在朗读...';
    const u = TTS.speakWord(this.current.w);
    if (!u) {
      $('btnClozePlay').className = 'play-btn';
      $('clozePlayCount').textContent = '发音失败，请重试';
      return;
    }
    u.onend = () => {
      $('btnClozePlay').className = 'play-btn';
      $('clozePlayCount').textContent = '已播放，请填入缺失的字母';
    };
  },

  reveal() {
    if (!this.current) return;
    $('clozeDisplay').textContent = this.current.w;
    const input = $('clozeInput').value.trim().toLowerCase();
    if (input === this.current.w.toLowerCase()) {
      $('clozeInput').className = 'correct';
      showToast('✅ 正确！', 'success');
    } else if (input) {
      $('clozeInput').className = 'wrong';
      showToast('❌ 正确答案：' + this.current.w, 'error');
    }
  },

  next() {
    this.index++;
    this._show();
  }
};

// ===== 速记模式 =====
const QuickMode = {
  words: [],
  round: 0,
  playing: false,

  _pickWords() {
    const stageData = WORD_DATA[state.stage];
    if (!stageData) return [];
    const gradeData = stageData.grades[state.grade];
    if (!gradeData) return [];
    let words;
    if (gradeData.units && state.unit && state.unit !== 'all') {
      const unit = gradeData.units.find(u => u.id === state.unit);
      words = unit ? [...unit.words] : [...gradeData.words];
    } else {
      words = [...gradeData.words];
    }
    return shuffle(words).slice(0, 5);
  },

  start() {
    this.words = this._pickWords();
    this.round = 0;
    this.playing = false;
    this._renderDots();
    this._renderInputs();
    $('quickStatus').textContent = '点击开始，连续播放5个单词';
    $('btnQuickStart').style.display = '';
    $('btnQuickStart').className = 'play-btn';
    $('btnQuickReveal').style.display = 'none';
  },

  _renderDots() {
    $('quickDots').innerHTML = this.words.map((_, i) =>
      `<span class="quick-dot" id="qdot${i}"></span>`
    ).join('');
  },

  _renderInputs() {
    $('quickInputs').innerHTML = this.words.map((_, i) =>
      `<div class="text-input-row" style="margin-bottom:8px;">
        <span style="width:24px;text-align:center;font-weight:600;color:var(--text-light);">${i + 1}.</span>
        <input type="text" id="quickInput${i}" placeholder="单词 ${i + 1}..." autocomplete="off" autocapitalize="off" spellcheck="false">
      </div>`
    ).join('');
  },

  async playAll() {
    if (this.playing) return;
    this.playing = true;
    $('btnQuickStart').style.display = 'none';
    $('btnQuickReveal').style.display = 'none';

    for (let i = 0; i < this.words.length; i++) {
      // 高亮当前圆点
      for (let j = 0; j < this.words.length; j++) {
        const dot = document.getElementById('qdot' + j);
        if (dot) dot.className = j < i ? 'quick-dot played' : j === i ? 'quick-dot current' : 'quick-dot';
      }
      $('quickStatus').textContent = `正在播放第 ${i + 1}/${this.words.length} 个单词...`;

      await new Promise(resolve => {
        TTS.cancel();
        const u = TTS.speakWord(this.words[i].w);
        if (!u) { resolve(); return; }
        u.onend = resolve;
        u.onerror = resolve;
      });
      // 单词之间间隔
      await new Promise(r => setTimeout(r, 1500));
    }

    // 播放完成
    for (let j = 0; j < this.words.length; j++) {
      const dot = document.getElementById('qdot' + j);
      if (dot) dot.className = 'quick-dot played';
    }
    $('quickStatus').textContent = '全部播放完毕！请按顺序写出你听到的单词';
    $('btnQuickStart').style.display = '';
    $('btnQuickStart').textContent = '🔄 重播全部';
    $('btnQuickStart').className = 'play-btn';
    $('btnQuickReveal').style.display = 'inline-flex';
    this.playing = false;
  },

  revealAll() {
    for (let i = 0; i < this.words.length; i++) {
      const input = document.getElementById('quickInput' + i);
      if (input) {
        input.value = this.words[i].w;
        input.className = 'correct';
      }
    }
    $('quickStatus').textContent = '答案已显示';
    // 显示音标和释义
    for (let i = 0; i < this.words.length; i++) {
      const el = document.getElementById('quickInput' + i);
      if (el) {
        el.placeholder = `${this.words[i].p} — ${this.words[i].m}`;
      }
    }
  }
};

// ===== 跟读模式 =====
const SpeakMode = {
  wordList: [],
  index: 0,
  current: null,

  _pickWords() {
    const stageData = WORD_DATA[state.stage];
    if (!stageData) return [];
    const gradeData = stageData.grades[state.grade];
    if (!gradeData) return [];
    let words;
    if (gradeData.units && state.unit && state.unit !== 'all') {
      const unit = gradeData.units.find(u => u.id === state.unit);
      words = unit ? [...unit.words] : [...gradeData.words];
    } else {
      words = [...gradeData.words];
    }
    return shuffle(words).slice(0, 10);
  },

  start() {
    this.wordList = this._pickWords();
    this.index = 0;
    this._show();
  },

  _show() {
    if (this.index >= this.wordList.length) {
      showToast('跟读练习完成！', 'success');
      $('speakTarget').textContent = '🎉 全部完成！';
      $('speechResult').className = 'speech-result hidden';
      return;
    }
    this.current = this.wordList[this.index];
    $('speakTarget').textContent = this.current.w;
    $('speechResult').className = 'speech-result hidden';
    $('speakPlayCount').textContent = '点击播放发音';
    $('btnSpeakPlay').className = 'play-btn';
    $('btnSpeakNext').style.display = 'none';
    $('btnStartRecord').style.display = '';
    $('btnStartRecord').textContent = '🎤 开始跟读';
  },

  play() {
    TTS.cancel();
    $('btnSpeakPlay').className = 'play-btn playing';
    $('speakPlayCount').textContent = '正在朗读...';
    const u = TTS.speakWord(this.current.w);
    if (!u) {
      $('btnSpeakPlay').className = 'play-btn';
      $('speakPlayCount').textContent = '发音失败，请重试';
      return;
    }
    u.onend = () => {
      $('btnSpeakPlay').className = 'play-btn';
      $('speakPlayCount').textContent = '请点击麦克风按钮跟读';
    };
  },

  startRecord() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      showToast('当前浏览器不支持语音识别，请使用Chrome或Edge浏览器', 'error');
      return;
    }

    if (this.recognition) {
      this.recognition.abort();
    }

    this.recognition = new SpeechRecognition();
    this.recognition.lang = state.accent;
    this.recognition.interimResults = false;
    this.recognition.maxAlternatives = 3;

    this.recognition.onstart = () => {
      $('btnStartRecord').textContent = '🔴 正在录音...';
      $('btnStartRecord').style.background = 'var(--danger)';
      $('btnStartRecord').style.color = '#fff';
      $('speechResult').className = 'speech-result hidden';
    };

    this.recognition.onresult = event => {
      const results = [];
      for (let i = 0; i < event.results.length; i++) {
        for (let j = 0; j < event.results[i].length; j++) {
          results.push(event.results[i][j].transcript.trim());
        }
      }
      this._evaluate(results);
    };

    this.recognition.onerror = event => {
      $('btnStartRecord').textContent = '🎤 开始跟读';
      $('btnStartRecord').style.background = '';
      $('btnStartRecord').style.color = '';
      if (event.error === 'no-speech') {
        showToast('没有检测到语音，请再试一次', 'info');
      } else if (event.error === 'not-allowed') {
        showToast('请允许麦克风权限后重试', 'error');
      } else {
        showToast('识别失败：' + event.error, 'error');
      }
    };

    this.recognition.onend = () => {
      $('btnStartRecord').textContent = '🎤 重新跟读';
      $('btnStartRecord').style.background = '';
      $('btnStartRecord').style.color = '';
      $('btnSpeakNext').style.display = '';
    };

    this.recognition.start();
  },

  _evaluate(results) {
    const target = this.current.w.toLowerCase().trim();
    let bestMatch = '';
    let bestScore = 0;

    for (const r of results) {
      const cleaned = r.toLowerCase().replace(/[^a-z\s]/g, '').trim();
      if (cleaned === target) {
        bestMatch = cleaned;
        bestScore = 100;
        break;
      }
      const score = this._similarity(cleaned, target);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = cleaned;
      }
    }

    $('speechResult').className = 'speech-result';
    const scoreEl = $('speechScore');
    scoreEl.textContent = bestScore + '%';
    scoreEl.className = 'speech-score ' + (bestScore >= 80 ? 'high' : bestScore >= 50 ? 'medium' : 'low');
    $('speechTranscript').textContent = '你说的是: "' + (bestMatch || '(未识别)') + '"';

    if (bestScore >= 80) {
      showToast('👏 发音很棒！', 'success');
    } else if (bestScore >= 50) {
      showToast('还可以，继续练习吧', 'info');
    } else {
      showToast('再试试，注意每个音节', 'error');
    }
  },

  _similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 100;
    // 简单的编辑距离相似度
    const matrix = [];
    for (let i = 0; i <= a.length; i++) {
      matrix[i] = [i];
      for (let j = 0; j <= b.length; j++) {
        if (i === 0) { matrix[i][j] = j; continue; }
        if (j === 0) { matrix[i][j] = i; continue; }
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    const maxLen = Math.max(a.length, b.length);
    return Math.round((1 - matrix[a.length][b.length] / maxLen) * 100);
  },

  next() {
    if (this.recognition) { this.recognition.abort(); }
    this.index++;
    this._show();
  }
};

// ===== 听音选词模式 =====
const HearChooseMode = {
  wordList: [],
  index: 0,
  current: null,
  answered: false,

  _pickWords() {
    const stageData = WORD_DATA[state.stage];
    if (!stageData) return [];
    const gradeData = stageData.grades[state.grade];
    if (!gradeData) return [];
    let words;
    if (gradeData.units && state.unit && state.unit !== 'all') {
      const unit = gradeData.units.find(u => u.id === state.unit);
      words = unit ? [...unit.words] : [...gradeData.words];
    } else {
      words = [...gradeData.words];
    }
    return shuffle(words).slice(0, 10);
  },

  start() {
    this.wordList = this._pickWords();
    this.index = 0;
    this._show();
  },

  _show() {
    if (this.index >= this.wordList.length) {
      showToast('听音选词完成！', 'success');
      $('hearChooseOptions').innerHTML = '<div style="text-align:center;padding:20px;">🎉 全部完成！</div>';
      return;
    }
    this.answered = false;
    this.current = this.wordList[this.index];
    $('hearChooseCount').textContent = '点击播放发音';
    $('btnHearChoosePlay').className = 'play-btn';
    $('btnHearChooseNext').style.display = 'none';

    // 生成选项（正确答案 + 3个干扰项）
    const allWords = [];
    const stageData = WORD_DATA[state.stage];
    if (stageData) {
      const gradeData = stageData.grades[state.grade];
      if (gradeData) allWords.push(...gradeData.words);
    }
    // 如果当前词库不足，补充干扰项
    if (allWords.length < 4) {
      for (const stage of ['primary', 'junior', 'senior']) {
        const sd = WORD_DATA[stage];
        if (!sd) continue;
        for (const gd of Object.values(sd.grades)) {
          allWords.push(...gd.words);
          if (allWords.length >= 200) break;
        }
        if (allWords.length >= 200) break;
      }
    }
    const distractors = shuffle(allWords.filter(w => w.w !== this.current.w)).slice(0, 3);
    const options = shuffle([this.current, ...distractors]);

    $('hearChooseOptions').innerHTML = options.map(w =>
      `<button class="option-btn" data-word="${w.w}">${w.w}</button>`
    ).join('');

    // 绑定点击
    $('hearChooseOptions').querySelectorAll('.option-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (this.answered) return;
        this.answered = true;
        $('btnHearChooseNext').style.display = 'inline-flex';

        if (btn.dataset.word === this.current.w) {
          btn.classList.add('correct');
          showToast('✅ 正确！', 'success');
        } else {
          btn.classList.add('wrong');
          showToast('❌ 正确答案是：' + this.current.w, 'error');
          Storage.addWrongWord(this.current, state.stage, state.grade);
          // 高亮正确答案
          $('hearChooseOptions').querySelectorAll('.option-btn').forEach(b => {
            if (b.dataset.word === this.current.w) b.classList.add('correct');
            b.disabled = true;
          });
        }
      });
    });
  },

  play() {
    TTS.cancel();
    $('btnHearChoosePlay').className = 'play-btn playing';
    $('hearChooseCount').textContent = '正在朗读...';
    const u = TTS.speakWord(this.current.w);
    if (!u) {
      $('btnHearChoosePlay').className = 'play-btn';
      $('hearChooseCount').textContent = '发音失败，请重试';
      return;
    }
    u.onend = () => {
      $('btnHearChoosePlay').className = 'play-btn';
      $('hearChooseCount').textContent = '请选择你听到的单词';
    };
  },

  next() {
    this.index++;
    this._show();
  }
};

// ===== 错词本 =====
const WrongBook = {
  render() {
    const words = Storage.getWrongWords();
    const now = Date.now();
    const dueWords = words.filter(w => w.nextReview <= now);
    const total = words.length;

    $('wrongCountLabel').textContent = `共 ${total} 个错词，${dueWords.length} 个待复习`;

    const list = $('wrongWordList');
    list.innerHTML = '';

    if (total === 0) {
      list.innerHTML = '<div style="text-align:center;padding:40px;color:var(--text-light);">暂无错词，继续加油！🎉</div>';
      return;
    }

    // 按错误次数降序排列
    const sorted = [...words].sort((a, b) => b.wrongCount - a.wrongCount);

    for (const w of sorted) {
      const item = document.createElement('div');
      item.className = 'wrong-word-item';

      const isDue = w.nextReview <= now;
      const daysLeft = Math.max(0, Math.ceil((w.nextReview - now) / (24 * 60 * 60 * 1000)));

      const main = document.createElement('div');
      main.className = 'wrong-word-main';

      const text = document.createElement('div');
      text.className = 'wrong-word-text';
      text.textContent = w.w;
      if (isDue) {
        const dueLabel = document.createElement('span');
        dueLabel.className = 'review-due';
        dueLabel.textContent = '待复习';
        text.appendChild(document.createTextNode(' '));
        text.appendChild(dueLabel);
      }
      main.appendChild(text);

      const info = document.createElement('div');
      info.className = 'wrong-word-info';
      info.textContent = `${w.p} — ${w.m} | 错${w.wrongCount}次${isDue ? '' : ' ' + daysLeft + '天后复习'}`;
      main.appendChild(info);
      item.appendChild(main);

      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:6px;';

      const btnSpeak = document.createElement('button');
      btnSpeak.className = 'tool-btn';
      btnSpeak.textContent = '🔊';
      btnSpeak.addEventListener('click', () => TTS.speakWord(w.w));
      actions.appendChild(btnSpeak);

      const btnRemove = document.createElement('button');
      btnRemove.className = 'tool-btn';
      btnRemove.textContent = '✓';
      btnRemove.addEventListener('click', () => {
        Storage.removeWrongWord(w);
        this.render();
        showToast('已从错词本移除', 'info');
      });
      actions.appendChild(btnRemove);

      item.appendChild(actions);
      list.appendChild(item);
    }
  },

  reviewWrong() {
    const dueWords = Storage.getWrongWords().filter(w => w.nextReview <= Date.now());
    if (dueWords.length === 0) {
      showToast('没有需要复习的错词', 'info');
      return;
    }
    const words = shuffle(dueWords).slice(0, Math.min(10, dueWords.length));
    switchMode('dictation', { words });
    showToast(`开始复习 ${words.length} 个错词`, 'info');
  }
};

// ===== 统计面板 =====
function updateStats() {
  const stats = Storage.getStats();
  $('statTotal').textContent = stats.total;
  $('statCorrect').textContent = stats.correct;
  $('statAccuracy').textContent = stats.accuracy + '%';
}

function updateHeaderBadge() {
  const words = Storage.getWrongWords();
  const due = words.filter(w => w.nextReview <= Date.now()).length;
  const badge = $('headerBadge');
  if (badge) {
    if (due > 0) { badge.textContent = due > 99 ? '99+' : String(due); badge.style.display = ''; }
    else { badge.style.display = 'none'; }
  }
}

// ===== 年级选择器 =====
function renderGradeBar() {
  const bar = $('gradeBar');
  let html = '<span style="font-size:13px;font-weight:600;color:var(--primary);padding:0 4px;">📚 选择年级：</span>';

  for (const [stageKey, stageData] of Object.entries(WORD_DATA)) {
    html += `<span class="grade-section-label">${stageData.name}</span>`;
    for (const [gradeKey, gradeData] of Object.entries(stageData.grades)) {
      const active = (state.stage === stageKey && state.grade === gradeKey) ? ' active' : '';
      html += `<button class="grade-chip${active}" data-stage="${stageKey}" data-grade="${gradeKey}">${gradeData.name}</button>`;
    }
  }

  bar.innerHTML = html;

  bar.querySelectorAll('.grade-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      state.stage = chip.dataset.stage;
      state.grade = chip.dataset.grade;
      state.unit = 'all';
      renderGradeBar();
      refreshCurrentMode();
    });
  });

  // 渲染单元选择栏
  renderUnitBar();
}

function renderUnitBar() {
  const bar = $('unitBar');
  const stageData = WORD_DATA[state.stage];
  if (!stageData) { bar.classList.remove('visible'); return; }
  const gradeData = stageData.grades[state.grade];
  if (!gradeData || !gradeData.units) { bar.classList.remove('visible'); return; }

  bar.classList.add('visible');
  let html = '<span class="unit-bar-label">📖 单元：</span>';
  html += `<button class="unit-chip${state.unit === 'all' ? ' active' : ''}" data-unit="all">全部</button>`;

  for (const unit of gradeData.units) {
    const done = Storage.getUnitProgress(state.stage, state.grade, unit.id);
    const total = unit.words.length;
    const pct = total > 0 ? Math.round(done.length / total * 100) : 0;
    const isDone = pct >= 100;
    const doneClass = isDone ? ' done' : '';
    const active = state.unit === unit.id ? ' active' : '';
    const countStr = total > 0 ? `<span class="chip-count">${done.length}/${total}</span>` : '';
    html += `<button class="unit-chip${active}${doneClass}" data-unit="${unit.id}">${unit.name}${countStr}</button>`;
  }

  bar.innerHTML = html;

  bar.querySelectorAll('.unit-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      state.unit = chip.dataset.unit;
      renderUnitBar();
      refreshCurrentMode();
    });
  });
}

// ===== 模式切换 =====
function switchMode(mode, options = {}) {
  state.mode = mode;

  // 更新标签激活状态
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  });

  // 隐藏所有视图
  const views = ['dictationView', 'sentenceView', 'clozeView', 'quickView', 'speakView', 'wrongView', 'hearChooseView', 'settingsView'];
  views.forEach(v => {
    const el = $(v);
    if (el) { el.classList.add('hidden'); el.classList.remove('fade-in'); }
  });

  // 显示目标视图
  const viewMap = {
    dictation: 'dictationView',
    sentence: 'sentenceView',
    cloze: 'clozeView',
    quick: 'quickView',
    speak: 'speakView',
    wrong: 'wrongView',
    hearChoose: 'hearChooseView',
  };
  const targetView = $(viewMap[mode]);
  if (targetView) {
    targetView.classList.remove('hidden');
    targetView.classList.add('fade-in');
  }

  // 初始化对应模式
  if (mode === 'dictation') {
    if (options.words) {
      DictationMode.wordList = options.words;
      DictationMode.index = 0;
      DictationMode.correct = 0;
      DictationMode.wrong = 0;
      state.words = options.words;
      state.played = false;
      DictationMode._showWord();
      $('dictProgressBar').style.width = '0%';
      $('dictProgressText').textContent = `0 / ${options.words.length}`;
    } else {
      DictationMode.start();
    }
    setTimeout(() => HandCanvas.resize(), 200);
  }
  else if (mode === 'sentence') SentenceMode.start();
  else if (mode === 'cloze') ClozeMode.start();
  else if (mode === 'quick') QuickMode.start();
  else if (mode === 'speak') SpeakMode.start();
  else if (mode === 'wrong') { WrongBook.render(); updateStats(); }
  else if (mode === 'hearChoose') HearChooseMode.start();
}

function refreshCurrentMode() {
  switchMode(state.mode);
}

// ===== 设置面板 =====
function showSettings() {
  document.querySelectorAll('.mode-tab').forEach(t => t.classList.remove('active'));
  ['dictationView','sentenceView','clozeView','quickView','speakView','wrongView','hearChooseView'].forEach(v => {
    const el = $(v); if (el) el.classList.add('hidden');
  });
  $('settingsView').classList.remove('hidden');
  $('settingsView').classList.add('fade-in');

  $('settingSpeed').value = state.speed;
  $('speedValue').textContent = state.speed.toFixed(2) + 'x';
  $('settingAccent').value = state.accent;
  $('toggleBlind').checked = state.blindMode;
  $('toggleGrid').checked = state.showGrid;
  $('settingCount').value = String(state.totalCount);
}

function hideSettings() {
  $('settingsView').classList.add('hidden');
  switchMode(state.mode);
}

// ===== 事件绑定 =====
function bindEvents() {
  // 模式切换
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.addEventListener('click', () => switchMode(tab.dataset.mode));
  });

  // 设置按钮
  $('btnSettings').addEventListener('click', showSettings);
  $('btnBackFromSettings').addEventListener('click', hideSettings);
  $('btnHeaderWrong').addEventListener('click', () => switchMode('wrong'));

  // 听写模式
  $('btnPlay').addEventListener('click', () => DictationMode.play());
  $('btnReplay').addEventListener('click', () => DictationMode.replay());
  $('btnReveal').addEventListener('click', () => DictationMode._revealAnswer());
  $('btnCorrect').addEventListener('click', () => DictationMode._mark(true));
  $('btnWrong').addEventListener('click', () => DictationMode._mark(false));
  $('btnNext').addEventListener('click', () => {
    if (DictationMode.index >= DictationMode.wordList.length) {
      // 已完成，点击重新开始
      DictationMode.start();
      $('btnNext').textContent = '➡ 下一个';
    } else {
      DictationMode._next();
    }
  });
  $('btnClear').addEventListener('click', () => HandCanvas.clear());
  $('btnUndo').addEventListener('click', () => HandCanvas.undo());
  $('penColor').addEventListener('change', e => HandCanvas.setColor(e.target.value));
  $('penSize').addEventListener('input', e => HandCanvas.setSize(e.target.value));

  // 句子听写
  $('btnSentencePlay').addEventListener('click', () => SentenceMode.play());
  $('btnSentenceReveal').addEventListener('click', () => SentenceMode.reveal());
  $('btnSentenceNext').addEventListener('click', () => SentenceMode.next());

  // 挖空填空
  $('btnClozePlay').addEventListener('click', () => ClozeMode.play());
  $('btnClozeReveal').addEventListener('click', () => ClozeMode.reveal());
  $('btnClozeNext').addEventListener('click', () => ClozeMode.next());

  // 速记
  $('btnQuickStart').addEventListener('click', () => QuickMode.playAll());
  $('btnQuickReveal').addEventListener('click', () => QuickMode.revealAll());
  $('btnQuickRetry').addEventListener('click', () => QuickMode.start());

  // 跟读
  $('btnSpeakPlay').addEventListener('click', () => SpeakMode.play());
  $('btnStartRecord').addEventListener('click', () => SpeakMode.startRecord());
  $('btnSpeakNext').addEventListener('click', () => SpeakMode.next());

  // 听音选词
  $('btnHearChoosePlay').addEventListener('click', () => HearChooseMode.play());
  $('btnHearChooseNext').addEventListener('click', () => HearChooseMode.next());

  // 错词本
  $('btnReviewWrong').addEventListener('click', () => WrongBook.reviewWrong());
  $('btnClearWrong').addEventListener('click', () => {
    if (confirm('确定要清空所有错词吗？此操作不可撤销。')) {
      Storage.clearWrongWords();
      WrongBook.render();
      updateStats();
      showToast('错词本已清空', 'info');
    }
  });
  $('btnExportWrong').addEventListener('click', () => {
    const words = Storage.getWrongWords();
    if (words.length === 0) { showToast('没有错词可导出', 'info'); return; }
    const text = words.map((w, i) =>
      `${i + 1}. ${w.w}\t${w.p}\t${w.m}\t错误${w.wrongCount}次`
    ).join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = '错词本_' + new Date().toISOString().slice(0, 10) + '.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('错词已导出', 'success');
  });

  // 设置
  $('settingSpeed').addEventListener('input', e => {
    const v = parseFloat(e.target.value);
    state.speed = v;
    $('speedValue').textContent = v.toFixed(2) + 'x';
    Storage.saveSettings({ speed: v });
  });
  $('settingAccent').addEventListener('change', e => {
    state.accent = e.target.value;
    Storage.saveSettings({ accent: e.target.value });
  });
  $('toggleBlind').addEventListener('change', function() {
    state.blindMode = this.checked;
    Storage.saveSettings({ blindMode: state.blindMode });
  });
  $('toggleGrid').addEventListener('change', function() {
    state.showGrid = this.checked;
    $('canvasWrapper').querySelector('.canvas-lines').style.display = state.showGrid ? '' : 'none';
    Storage.saveSettings({ showGrid: state.showGrid });
  });
  $('settingCount').addEventListener('change', e => {
    state.totalCount = parseInt(e.target.value);
    Storage.saveSettings({ count: state.totalCount });
  });

  // 文本输入：与画布同步（用户打字时自动填入）
  $('textInput').addEventListener('input', e => {
    // 用户可以在手写之外也打字
  });

  // 切换键盘输入（防止手写时误触弹出软键盘）
  $('btnToggleKeyboard').addEventListener('click', () => {
    const input = $('textInput');
    if (input.readOnly) {
      input.readOnly = false;
      input.focus();
      showToast('已开启键盘输入', 'info');
    } else {
      input.readOnly = true;
      input.blur();
      showToast('已关闭键盘输入，使用手写', 'info');
    }
  });

  // 键盘快捷键
  document.addEventListener('keydown', e => {
    const tag = e.target.tagName;
    const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (isInput && e.target.id !== 'textInput') return;

    // 全局：Esc 关闭设置面板
    if (e.key === 'Escape') {
      if (!$('settingsView').classList.contains('hidden')) {
        hideSettings();
        return;
      }
    }

    // 听写模式快捷键
    if (state.mode === 'dictation') {
      if (e.code === 'Space' && !isInput) {
        e.preventDefault();
        if (!state.played) DictationMode.play();
        else DictationMode.replay();
        return;
      }
      if (e.code === 'Enter' && !isInput) {
        e.preventDefault();
        const nextVisible = $('btnNext').style.display !== 'none';
        const correctVisible = $('btnCorrect').style.display !== 'none';
        if (nextVisible) {
          if (DictationMode.index >= DictationMode.wordList.length) {
            DictationMode.start();
            $('btnNext').textContent = '➜ 下一个';
          } else {
            DictationMode._next();
          }
        } else if (correctVisible) {
          DictationMode._mark(true);
        }
        return;
      }
      if (e.code === 'KeyZ' && (e.ctrlKey || e.metaKey) && !isInput) {
        e.preventDefault();
        HandCanvas.undo();
        return;
      }
      if (e.code === 'KeyC' && (e.ctrlKey || e.metaKey) && !isInput && $('btnCorrect').style.display !== 'none') {
        e.preventDefault();
        DictationMode._mark(true);
        return;
      }
      if (e.code === 'KeyX' && (e.ctrlKey || e.metaKey) && !isInput && $('btnWrong').style.display !== 'none') {
        e.preventDefault();
        DictationMode._mark(false);
        return;
      }
    }
  });
}

// ===== 构建全词列表 =====
function buildAllWords() {
  for (const stageData of Object.values(WORD_DATA)) {
    for (const gradeData of Object.values(stageData.grades)) {
      if (gradeData.units && (!gradeData.words || gradeData.words.length === 0)) {
        const all = [];
        for (const unit of gradeData.units) { all.push(...unit.words); }
        gradeData.words = all;
      }
    }
  }
}

// ===== 初始化 =====
async function init() {
  try {
    if (typeof WORD_DATA === 'undefined') {
      throw new Error('词库数据未加载，请检查 js/words.js 是否正常引入');
    }
    // 合并单元词汇为全词列表
    buildAllWords();
    // 恢复设置
    const settings = Storage.getSettings();
    Object.assign(state, {
      blindMode: settings.blindMode,
      speed: settings.speed,
      accent: settings.accent,
      showGrid: settings.showGrid,
      totalCount: settings.count || 10
    });

    // 预加载 TTS 语音引擎
    TTS.loadVoices();

    // 渲染年级选择器（加提示标签）
    renderGradeBar();

    // 绑定事件
    bindEvents();

    // 初始化手写画布
    HandCanvas.init();

  // 应用设置到UI
  $('toggleBlind').checked = state.blindMode;
  $('toggleGrid').checked = state.showGrid;
  if (!state.showGrid) {
    $('canvasWrapper').querySelector('.canvas-lines').style.display = 'none';
  }
  $('settingSpeed').value = state.speed;
  $('speedValue').textContent = state.speed.toFixed(2) + 'x';
  $('settingCount').value = String(state.totalCount);

  // 启动默认模式
  switchMode('dictation');
  updateHeaderBadge();

  // 画布大小调整
  setTimeout(() => HandCanvas.resize(), 100);
  window.addEventListener('resize', () => HandCanvas.resize());

  console.log('📝 英语听写练习已就绪');
  } catch (e) {
    const bar = $('gradeBar');
    if (bar) { bar.innerHTML = '❌ 错误: ' + e.message + ' (行' + e.lineNumber + ')'; bar.style.color = 'red'; }
  }
}

// 启动应用
document.addEventListener('DOMContentLoaded', init);
