// ==UserScript==
// @name         电子科技大学(UESTC) 教务评教全自动助手
// @namespace    https://eams.uestc.edu.cn/
// @version      1.1.0
// @description  支持电子科大 EAMS 评教全四阶段（星级评分、教材评价、教师评教、最终汇总提交），全站常驻按需显隐（无需刷新），动态适配任意课程数与五星区间，自动生成互不重复的主观评语。
// @author       Antigravity
// @match        https://eams.uestc.edu.cn/eams/*
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY_STATE = 'uestc_eval_helper_state_v1';
  const STORAGE_KEY_COMMENTS = 'uestc_eval_helper_used_comments_v1';

  const DEFAULT_CONFIG = {
    starRandom: true,         // 阶段一是否随机挑选五星课程（false 则按顺序前 N 门）
    aiDefault: 'no',          // 阶段三 AI 3题默认：'no' | 'yes' | 'skip'
    indexMode: 'random',      // 阶段三评教指标：'random'(随机5-8项) | 'all'(全选)
    autoFinalSubmit: false,   // 最后一门教师评教是否自动提交（默认暂停给用户确认）
    stepDelayMs: 900          // 全自动模式下每步操作间隔（毫秒）
  };

  // ==================== 持久化状态 ====================
  function loadState() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY_STATE);
      if (!raw) return { running: false, config: { ...DEFAULT_CONFIG } };
      const parsed = JSON.parse(raw);
      return {
        running: Boolean(parsed.running),
        config: { ...DEFAULT_CONFIG, ...(parsed.config || {}) }
      };
    } catch {
      return { running: false, config: { ...DEFAULT_CONFIG } };
    }
  }

  function saveState(state) {
    try {
      sessionStorage.setItem(STORAGE_KEY_STATE, JSON.stringify(state));
    } catch {
      // ignore
    }
  }

  function loadUsedComments() {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY_COMMENTS);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  }

  function saveUsedComments(set) {
    try {
      sessionStorage.setItem(STORAGE_KEY_COMMENTS, JSON.stringify([...set]));
    } catch {
      // ignore
    }
  }

  let appState = loadState();
  let busy = false;
  let lastActionSignature = '';
  let observerTimer = null;

  // ==================== 防雷同评语生成器 ====================
  const COMMENT_PARTS = {
    openers: [
      '老师备课非常充分，授课条理清晰，重点和难点讲解得很透彻。',
      '课堂节奏把握得很好，内容组织逻辑性强，听课体验很顺畅。',
      '老师治学严谨、教学认真负责，课程知识体系梳理得十分清楚。',
      '授课深入浅出，善于把抽象概念讲明白，课堂信息量适中且扎实。',
      '老师讲解耐心细致，对课程核心内容的把握非常到位，板书和课件都很清晰。',
      '整个学期的课程安排紧凑合理，老师讲课声音洪亮、思路明晰。',
      '老师专业功底深厚，课堂上能够结合实际案例剖析知识点，通俗易懂。',
      '教学态度端正热情，每一节课都能感受到老师的用心准备。'
    ],
    middles: [
      '平时在课堂上注重与同学互动，能够及时解答大家遇到的疑惑，学习氛围很好。',
      '例题选取很有代表性，课后作业与课堂内容衔接紧密，有助于巩固所学。',
      '能够启发大家独立思考，不仅传授了基础知识，也拓宽了专业视野。',
      '课件资料整理得很规范，复习起来很有抓手，能看出花了不少心思。',
      '对难点部分会放慢节奏反复强调，照顾到了不同基础同学的接受程度。',
      '将理论知识与工程/实践应用结合得比较好，让原本枯燥的内容生动了不少。',
      '答疑非常及时耐心，对作业和实验中的问题给出的反馈也很有针对性。',
      '课堂时间利用率高，重难点分配合理，跟着老师的思路走效率很高。'
    ],
    closers: [
      '这门课让我收获颇丰，感谢老师一学期的辛勤付出！',
      '整体学习获得感很强，非常满意老师的教学，辛苦了！',
      '通过本课程打下了扎实的基础，衷心感谢老师的悉心指导。',
      '总体体验非常好，期待以后还有机会选修老师的课程。',
      '一学期下来能力提升明显，向认真负责的老师表示感谢！',
      '是一门含金量很高、体验很棒的课程，感谢老师的耐心教导。'
    ]
  };

  function pickRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function generateUniqueComment() {
    const used = loadUsedComments();
    for (let attempt = 0; attempt < 200; attempt++) {
      const candidate = `${pickRandom(COMMENT_PARTS.openers)}${pickRandom(COMMENT_PARTS.middles)}${pickRandom(COMMENT_PARTS.closers)}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        saveUsedComments(used);
        return candidate;
      }
    }
    const fallback = `${pickRandom(COMMENT_PARTS.openers)}${pickRandom(COMMENT_PARTS.closers)}（收获很大）`;
    used.add(fallback);
    saveUsedComments(used);
    return fallback;
  }

  // ==================== DOM 工具函数 ====================
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function shuffle(array) {
    const a = array.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function setNativeValue(el, value) {
    el.focus();
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function withAutoConfirm(patterns, fn) {
    const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const originalConfirm = win.confirm;
    let restored = false;

    const restore = () => {
      if (!restored) {
        win.confirm = originalConfirm;
        restored = true;
      }
    };

    win.confirm = function (msg) {
      const text = String(msg || '');
      if (patterns.some((p) => text.includes(p))) {
        return true;
      }
      return originalConfirm.call(win, msg);
    };

    try {
      fn();
    } finally {
      setTimeout(restore, 1500);
    }
  }

  // ==================== 阶段识别 ====================
  function normalizeBtnText(el) {
    return (el?.value || el?.textContent || '').replace(/\s+/g, '');
  }

  function findEvaluateFormBtn(keyword) {
    const form = document.querySelector('#evaluateForm');
    if (!form) return null;
    const buttons = Array.from(form.querySelectorAll('input[type="button"], input[type="submit"], button'));
    return buttons.find((b) => normalizeBtnText(b).includes(keyword)) || null;
  }

  function detectStage() {
    if (
      document.querySelector('#evaluateForm') &&
      document.querySelectorAll('#evaluateForm td[id^="starTd_"]').length > 0
    ) {
      if (findEvaluateFormBtn('下一步')) {
        return 'STAR_LIST';
      }
      if (findEvaluateFormBtn('提交')) {
        return 'FINAL_SUMMARY';
      }
      return 'STAR_LIST';
    }
    if (
      document.querySelector('#actionForm[action*="finishAnswer"]') &&
      document.querySelectorAll('#question-list .qBox.objective').length > 0
    ) {
      return 'TEXTBOOK_FORM';
    }
    if (
      document.querySelector('#qtForm') &&
      document.querySelector('input[value*="进入教师评教"]')
    ) {
      return 'TEXTBOOK_LIST';
    }
    if (
      document.querySelector('form[name="qtnaireEvaForm"]') &&
      document.querySelector('#evaText')
    ) {
      return 'TEACHER_FORM';
    }
    return 'UNKNOWN';
  }

  function getStageLabel(stage) {
    switch (stage) {
      case 'STAR_LIST': return '阶段一：课程星级评分';
      case 'TEXTBOOK_LIST': return '阶段二：教材评价列表';
      case 'TEXTBOOK_FORM': return '阶段二：单本教材问卷';
      case 'TEACHER_FORM': return '阶段三：教师逐门评教';
      case 'FINAL_SUMMARY': return '阶段四：最终汇总提交';
      default: return '未检测到评教表单';
    }
  }

  const LOADING_HINT_PATTERNS = ['校验中', '请稍后', '请稍候', '加载中', '提交中', '处理中', '正在'];

  function getVisibleText(selector) {
    const el = document.querySelector(selector);
    if (!el) return '';
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return '';
    return (el.innerText || '').trim();
  }

  function getPageTipState() {
    const raw = [getVisibleText('#validate-result'), getVisibleText('#tipDiv')]
      .filter(Boolean)
      .join(' | ');
    if (!raw) return { type: 'NONE', text: '' };
    if (LOADING_HINT_PATTERNS.some((p) => raw.includes(p))) {
      return { type: 'LOADING', text: raw };
    }
    return { type: 'ERROR', text: raw };
  }

  // ==================== 阶段一：星级评分 ====================
  function parseFiveStarRange(totalCount) {
    const bodyText = document.body.innerText || '';
    const rangeMatch = bodyText.match(/(\d+)\s*[-~～至]\s*(\d+)\s*门五星/);
    if (rangeMatch) {
      const min = parseInt(rangeMatch[1], 10);
      const max = parseInt(rangeMatch[2], 10);
      return {
        min: Math.min(min, totalCount),
        max: Math.min(max, totalCount),
        source: `页面要求 ${min}-${max} 门`
      };
    }
    const singleMatch = bodyText.match(/(\d+)\s*门五星/);
    if (singleMatch) {
      const n = Math.min(parseInt(singleMatch[1], 10), totalCount);
      return { min: n, max: n, source: `页面要求 ${n} 门` };
    }
    const fallbackMin = Math.max(1, Math.floor(totalCount * 0.3));
    const fallbackMax = Math.max(fallbackMin, Math.floor(totalCount * 0.5));
    return {
      min: Math.min(fallbackMin, totalCount),
      max: Math.min(fallbackMax, totalCount),
      source: '默认比例估算'
    };
  }

  function fillStageStarList() {
    const starTds = Array.from(document.querySelectorAll('#evaluateForm td[id^="starTd_"]'));
    if (starTds.length === 0) return { ok: false, msg: '未找到课程星级行' };

    const { min, max, source } = parseFiveStarRange(starTds.length);
    const targetFive = Math.min(starTds.length, Math.max(min, Math.floor((min + max) / 2)));

    const indices = starTds.map((_, idx) => idx);
    const fiveSet = new Set(
      (appState.config.starRandom ? shuffle(indices) : indices).slice(0, targetFive)
    );

    starTds.forEach((td, idx) => {
      const starLevel = fiveSet.has(idx) ? 5 : 4;
      const starLink = td.querySelector(`ul > li:nth-child(${starLevel}) > a`);
      if (starLink) starLink.click();
    });

    return {
      ok: true,
      msg: `共 ${starTds.length} 门，已选 ${targetFive} 门五星 + ${starTds.length - targetFive} 门四星（${source}）`
    };
  }

  function submitStageStarList() {
    const nextBtn = findEvaluateFormBtn('下一步');
    if (!nextBtn) return false;
    nextBtn.click();
    return true;
  }

  // ==================== 阶段二：教材评价 ====================
  function runStageTextbookList(autoAdvance) {
    const pendingLinks = Array.from(
      document.querySelectorAll('a[href*="evaluate!textbookEval.action"]')
    );
    if (pendingLinks.length > 0) {
      if (autoAdvance) {
        pendingLinks[0].click();
        return { ok: true, msg: `剩余 ${pendingLinks.length} 本未评教材，正在打开第 1 本...` };
      }
      return { ok: true, msg: `当前剩余 ${pendingLinks.length} 本未评教材（可点击“全自动”依次完成）` };
    }

    const enterTeacherBtn = document.querySelector('input[value*="进入教师评教"]');
    if (enterTeacherBtn) {
      if (autoAdvance) {
        enterTeacherBtn.click();
        return { ok: true, msg: '教材已全部评完，正在进入教师评教...' };
      }
      return { ok: true, msg: '教材已全部评完，可点击“提交，进入教师评教”' };
    }
    return { ok: false, msg: '未找到未评教材或进入教师评教按钮' };
  }

  function fillStageTextbookForm() {
    const boxes = Array.from(document.querySelectorAll('#question-list .qBox.objective'));
    if (boxes.length === 0) return { ok: false, msg: '未找到教材客观题' };

    boxes.forEach((box) => {
      const bestOption =
        box.querySelector('input.option-radio[index="0"]') ||
        box.querySelector('input[type="radio"]');
      if (bestOption && !bestOption.checked) {
        bestOption.click();
      }
    });

    return { ok: true, msg: `已填完 ${boxes.length} 道教材客观题（最高档）` };
  }

  function submitStageTextbookForm() {
    const subBtn = document.querySelector('#sub');
    if (!subBtn) return false;
    withAutoConfirm(['确认要继续吗', '不能修改'], () => {
      subBtn.click();
    });
    return true;
  }

  // ==================== 阶段三：教师评教 ====================
  function findTeacherNextOrSubmitBtn() {
    const form = document.querySelector('form[name="qtnaireEvaForm"]');
    if (!form) return { btn: null, isFinal: false };
    const buttons = Array.from(form.querySelectorAll('input[type="button"], input[type="submit"], button'));

    const normalize = (b) => (b.value || b.textContent || '').replace(/\s+/g, '');

    const nextBtn = buttons.find((b) => normalize(b).includes('下一步'));
    if (nextBtn) return { btn: nextBtn, isFinal: false };

    const finalBtn = buttons.find((b) => {
      const t = normalize(b);
      if (!t || t.includes('上一步') || t.includes('返回') || t.includes('暂存') || t.includes('取消')) return false;
      return t.includes('确认') || t.includes('提交') || t.includes('完成') || t.includes('保存');
    });
    if (finalBtn) return { btn: finalBtn, isFinal: true };

    return { btn: null, isFinal: false };
  }

  function fillStageTeacherForm() {
    const form = document.querySelector('form[name="qtnaireEvaForm"]');
    if (!form) return { ok: false, msg: '未找到教师评教表单' };

    // 1. AI 教学情况 3 道单选
    if (appState.config.aiDefault !== 'skip') {
      const radioIdx = appState.config.aiDefault === 'yes' ? 0 : 1;
      ['aiContent', 'aiAuxiliary', 'aiAgent'].forEach((name) => {
        const radios = form.querySelectorAll(`input[type="radio"][name="${name}"]`);
        if (radios[radioIdx]) {
          radios[radioIdx].click();
        }
      });
    }

    // 2. 评教指标多选（至少选 3 个）
    const checkboxes = Array.from(form.querySelectorAll('input[type="checkbox"][name="evaIndex"]'));
    if (checkboxes.length > 0) {
      checkboxes.forEach((cb) => {
        if (cb.checked) cb.click();
      });

      let selected = checkboxes;
      if (appState.config.indexMode === 'random' && checkboxes.length > 4) {
        const minPick = Math.min(5, checkboxes.length);
        const maxPick = Math.min(8, checkboxes.length);
        const count = minPick + Math.floor(Math.random() * (maxPick - minPick + 1));
        selected = shuffle(checkboxes).slice(0, count);
      }
      selected.forEach((cb) => {
        if (!cb.checked) cb.click();
      });
    }

    // 3. 防雷同文字评价
    const textarea = form.querySelector('#evaText');
    let commentPreview = '';
    if (textarea) {
      const comment = generateUniqueComment();
      setNativeValue(textarea, comment);
      commentPreview = comment.slice(0, 16) + '...';
    }

    return {
      ok: true,
      msg: `已填好当前教师（指标 ${form.querySelectorAll('input[name="evaIndex"]:checked').length} 项，评语：${commentPreview}）`
    };
  }

  // ==================== 调度引擎 ====================
  function getCurrentPageSignature(stage) {
    if (stage === 'TEACHER_FORM') {
      const form = document.querySelector('form[name="qtnaireEvaForm"]');
      const evaId = form?.querySelector('input[name="evaResult.id"]')?.value || '';
      const progressText = (document.body.innerText.match(/当前第\s*\d+\s*门/) || [''])[0];
      const headerRow = (form?.querySelector('tr:nth-child(2)')?.innerText || '').replace(/\s+/g, ' ').slice(0, 40);
      return `${stage}:${evaId}:${progressText}:${headerRow}`;
    }
    if (stage === 'TEXTBOOK_FORM') {
      const tbId = document.querySelector('#actionForm input[name="evaTextbook.id"]')?.value || location.href;
      return `${stage}:${tbId}`;
    }
    if (stage === 'TEXTBOOK_LIST') {
      const cnt = document.querySelectorAll('a[href*="evaluate!textbookEval.action"]').length;
      return `${stage}:pending=${cnt}`;
    }
    return `${stage}:${location.href}`;
  }

  async function executeFillOnly() {
    const stage = detectStage();
    if (stage === 'STAR_LIST') {
      const res = fillStageStarList();
      updateStatus(res.msg);
    } else if (stage === 'TEXTBOOK_LIST') {
      const res = runStageTextbookList(false);
      updateStatus(res.msg);
    } else if (stage === 'TEXTBOOK_FORM') {
      const res = fillStageTextbookForm();
      updateStatus(res.msg);
    } else if (stage === 'TEACHER_FORM') {
      const res = fillStageTeacherForm();
      updateStatus(res.msg);
    } else if (stage === 'FINAL_SUMMARY') {
      const submitBtn = findEvaluateFormBtn('提交');
      if (submitBtn) {
        submitBtn.style.outline = '3px solid #ef4444';
        submitBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      updateStatus('已到达最终汇总页，请核对后点击页面底部「提交」完成全部评教。');
    } else {
      updateStatus('当前页面不在评教步骤中');
    }
  }

  async function autoTick() {
    if (!appState.running || busy) return;

    const stage = detectStage();
    refreshPanelUI();
    if (stage === 'UNKNOWN') return;

    const tipState = getPageTipState();
    if (tipState.type === 'LOADING') {
      updateStatus(`等待系统响应：${tipState.text}`);
      setTimeout(() => {
        if (appState.running) autoTick();
      }, 600);
      return;
    }
    if (tipState.type === 'ERROR') {
      stopAuto(`页面提示校验信息，已暂停：${tipState.text}`);
      return;
    }

    const sig = getCurrentPageSignature(stage);
    if (sig === lastActionSignature) return;

    busy = true;
    lastActionSignature = sig;

    try {
      if (stage === 'STAR_LIST') {
        const res = fillStageStarList();
        updateStatus(res.msg + '，即将点击下一步...');
        await sleep(appState.config.stepDelayMs);
        if (!appState.running) return;
        submitStageStarList();
      } else if (stage === 'TEXTBOOK_LIST') {
        const res = runStageTextbookList(true);
        updateStatus(res.msg);
      } else if (stage === 'TEXTBOOK_FORM') {
        const res = fillStageTextbookForm();
        updateStatus(res.msg + '，即将自动提交...');
        await sleep(appState.config.stepDelayMs);
        if (!appState.running) return;
        submitStageTextbookForm();
      } else if (stage === 'TEACHER_FORM') {
        const res = fillStageTeacherForm();
        const { btn, isFinal } = findTeacherNextOrSubmitBtn();
        if (!btn) {
          stopAuto(res.msg + '（未识别到翻页/确认按钮，请手动点击）');
          return;
        }
        updateStatus(res.msg + (isFinal ? '，即将点击确认进入最终汇总...' : '，即将进入下一门...'));
        await sleep(appState.config.stepDelayMs);
        if (!appState.running) return;
        withAutoConfirm(['确认', '提交', '不能修改'], () => {
          btn.click();
        });
      } else if (stage === 'FINAL_SUMMARY') {
        const submitBtn = findEvaluateFormBtn('提交');
        if (!submitBtn) {
          stopAuto('已到达最终汇总页，未找到「提交」按钮，请手动提交。');
          return;
        }
        if (!appState.config.autoFinalSubmit) {
          stopAuto('已到达最终汇总页！请核对无误后手动点击「提交」完成评教。');
          submitBtn.style.outline = '3px solid #ef4444';
          submitBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        updateStatus('已到达最终汇总页，即将自动点击最终「提交」...');
        await sleep(appState.config.stepDelayMs);
        if (!appState.running) return;
        withAutoConfirm(['确认', '提交', '不能修改'], () => {
          submitBtn.click();
        });
        stopAuto('已点击最终「提交」，全部评教完成！');
      }
    } finally {
      busy = false;
    }
  }

  function startAuto() {
    lastActionSignature = '';
    appState.running = true;
    saveState(appState);
    refreshPanelUI();
    autoTick();
  }

  function stopAuto(reason) {
    appState.running = false;
    saveState(appState);
    refreshPanelUI();
    if (reason) updateStatus(reason);
  }

  // ==================== 悬浮控制面板 ====================
  let panelEls = null;

  function updateStatus(text) {
    if (panelEls?.status) {
      panelEls.status.textContent = text;
    }
  }

  function refreshPanelUI() {
    const stage = detectStage();
    const shouldShow = stage !== 'UNKNOWN';

    if (!shouldShow) {
      if (panelEls?.root) {
        panelEls.root.style.display = 'none';
      }
      return;
    }

    if (!panelEls) {
      mountPanel();
    }
    if (!panelEls) return;

    panelEls.root.style.display = 'block';
    panelEls.stageBadge.textContent = getStageLabel(stage);
    panelEls.autoBtn.textContent = appState.running ? '⏹ 停止全自动' : '▶ 开始全自动';
    panelEls.autoBtn.style.background = appState.running ? '#dc2626' : '#2563eb';
  }

  function mountPanel() {
    if (document.getElementById('uestc-eval-helper-panel')) return;

    const panel = document.createElement('div');
    panel.id = 'uestc-eval-helper-panel';
    panel.style.cssText = [
      'position:fixed',
      'right:18px',
      'bottom:18px',
      'z-index:999999',
      'width:290px',
      'background:#ffffff',
      'border:1px solid #d1d5db',
      'border-radius:10px',
      'box-shadow:0 10px 25px rgba(0,0,0,0.16)',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif',
      'font-size:13px',
      'color:#1f2937',
      'overflow:hidden'
    ].join(';');

    panel.innerHTML = `
      <div style="background:#1e3a8a;color:#fff;padding:9px 12px;display:flex;justify-content:space-between;align-items:center;">
        <strong style="font-size:13px;">UESTC 评教助手 v1.1.0</strong>
        <span id="ueh-stage" style="font-size:11px;background:rgba(255,255,255,0.2);padding:2px 6px;border-radius:4px;">检测中...</span>
      </div>
      <div style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
        <div style="display:flex;gap:8px;">
          <button id="ueh-fill-btn" type="button" style="flex:1;padding:7px 0;border:none;border-radius:6px;background:#059669;color:#fff;cursor:pointer;font-weight:600;">填充当前页</button>
          <button id="ueh-auto-btn" type="button" style="flex:1;padding:7px 0;border:none;border-radius:6px;background:#2563eb;color:#fff;cursor:pointer;font-weight:600;">▶ 开始全自动</button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
          <label>AI 3题默认：</label>
          <select id="ueh-ai-select" style="padding:2px 6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;">
            <option value="no">全部选「否」</option>
            <option value="yes">全部选「是」</option>
            <option value="skip">不自动填写</option>
          </select>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;">
          <label>指标勾选：</label>
          <select id="ueh-idx-select" style="padding:2px 6px;border:1px solid #cbd5e1;border-radius:4px;font-size:12px;">
            <option value="random">随机 5~8 项</option>
            <option value="all">全部勾选</option>
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;">
          <input id="ueh-final-chk" type="checkbox">
          <span>允许最终汇总页自动提交</span>
        </label>
        <div id="ueh-status" style="background:#f3f4f6;border-radius:6px;padding:7px 8px;font-size:12px;color:#374151;line-height:1.4;min-height:34px;">
          就绪：可先点“填充当前页”预览效果，或直接“开始全自动”。
        </div>
      </div>
    `;

    document.body.appendChild(panel);

    panelEls = {
      root: panel,
      stageBadge: panel.querySelector('#ueh-stage'),
      fillBtn: panel.querySelector('#ueh-fill-btn'),
      autoBtn: panel.querySelector('#ueh-auto-btn'),
      aiSelect: panel.querySelector('#ueh-ai-select'),
      idxSelect: panel.querySelector('#ueh-idx-select'),
      finalChk: panel.querySelector('#ueh-final-chk'),
      status: panel.querySelector('#ueh-status')
    };

    panelEls.aiSelect.value = appState.config.aiDefault;
    panelEls.idxSelect.value = appState.config.indexMode;
    panelEls.finalChk.checked = appState.config.autoFinalSubmit;

    panelEls.fillBtn.addEventListener('click', () => {
      executeFillOnly();
    });

    panelEls.autoBtn.addEventListener('click', () => {
      if (appState.running) {
        stopAuto('已手动停止全自动。');
      } else {
        startAuto();
      }
    });

    panelEls.aiSelect.addEventListener('change', (e) => {
      appState.config.aiDefault = e.target.value;
      saveState(appState);
    });

    panelEls.idxSelect.addEventListener('change', (e) => {
      appState.config.indexMode = e.target.value;
      saveState(appState);
    });

    panelEls.finalChk.addEventListener('change', (e) => {
      appState.config.autoFinalSubmit = e.target.checked;
      saveState(appState);
    });

    refreshPanelUI();
  }

  // ==================== 启动与 AJAX DOM 监听 ====================
  function init() {
    refreshPanelUI();
    if (appState.running && detectStage() !== 'UNKNOWN') {
      setTimeout(autoTick, 500);
    }

    const observer = new MutationObserver(() => {
      if (panelEls && !document.body.contains(panelEls.root)) {
        panelEls = null;
      }
      clearTimeout(observerTimer);
      observerTimer = setTimeout(() => {
        refreshPanelUI();
        if (appState.running && detectStage() !== 'UNKNOWN') {
          autoTick();
        }
      }, 450);
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  init();
})();
