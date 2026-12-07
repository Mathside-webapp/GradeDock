(function () {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const Store = window.GradeDockStore;

  const state = {
    user: null,
    classes: [],
    exams: [],
    students: [],
    results: [],
    scan: null,
    scanImageBlob: null,
    lastScanSource: null,
    currentPage: 'dashboard'
  };

  let cameraAssistTimer = null;
  let cameraAssistBusy = false;
  let cameraAssistLastState = '';
  const transientToastKeys = new Map();

  const subtitles = {
    dashboard: 'Overview of your classes and assessments',
    classes: 'Organize grade levels and sections',
    exams: 'Create assessments, keys, and downloadable answer sheets',
    scan: 'Choose a section, then capture or upload an answer sheet',
    results: 'Review scores organized by section/class',
    analytics: 'See performance patterns across assessments',
    archives: 'Archived classes and exams can be restored anytime',
    settings: 'Profile, connection, and app preferences'
  };

  const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[m]));

  function classLabel(c) {
    if (!c) return 'Unassigned';
    return c.section || c.name || 'Section';
  }

  function resultClassLabel(r) {
    if (r.class_name) return r.class_name;
    return classLabel(state.classes.find(c => c.id === r.class_id));
  }

  function examTitle(id) {
    return state.exams.find(e => e.id === id)?.title || 'Exam';
  }

  function toast(message, type = 'ok') {
    const host = $('#toastHost');
    if (!host) return;
    const key = `${type}:${message}`;
    const now = Date.now();
    // Duplicate errors from multiple callbacks should never cover the camera.
    if (now - (transientToastKeys.get(key) || 0) < 3000) return;
    transientToastKeys.set(key, now);
    if (transientToastKeys.size > 60) transientToastKeys.clear();
    // Present one brief and readable notice at a time, without stacking.
    host.replaceChildren();
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', type === 'warn' ? 'alert' : 'status');
    el.textContent = message;
    host.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }

  function modal(html) {
    $('#modalHost').innerHTML = `<div class="modal-backdrop"><div class="modal-card">${html}</div></div>`;
    $('.modal-backdrop').addEventListener('click', e => {
      if (e.target === e.currentTarget) closeModal();
    });
    $$('[data-close-modal]').forEach(b => b.onclick = closeModal);
  }

  function closeModal() { $('#modalHost').innerHTML = ''; }

  function processModal(title, message, icon = 'GD') {
    $('#modalHost').innerHTML = `<div class="modal-backdrop process-backdrop"><div class="modal-card process-card" role="status" aria-live="polite">
      <div class="process-animation"><span class="process-logo">${esc(icon)}</span><i></i><i></i><i></i></div>
      <h3>${esc(title)}</h3><p>${esc(message)}</p>
    </div></div>`;
  }

  function successModal(title, message, detail = '', buttonLabel = 'Done', onDone = null) {
    modal(`<div class="success-process-card">
      <div class="success-checkmark">✓</div>
      <span class="kicker">GRADEDock</span>
      <h3>${esc(title)}</h3><p>${esc(message)}</p>
      ${detail ? `<div class="success-process-detail">${esc(detail)}</div>` : ''}
      <div class="modal-actions"><button type="button" id="successProcessDone" class="btn btn-primary">${esc(buttonLabel)}</button></div>
    </div>`);
    $('#successProcessDone').onclick = () => { closeModal(); if (typeof onDone === 'function') onDone(); };
  }

  function go(page) {
    if (page !== 'scan' && state.currentPage === 'scan') {
      stopCameraAssist();
      window.GradeDockScanner?.stopCamera?.($('#cameraVideo'));
      $('#cameraPlaceholder')?.classList.remove('hidden');
      if ($('#captureBtn')) $('#captureBtn').disabled = true;
    }
    state.currentPage = page;
    $$('.page').forEach(x => x.classList.remove('active'));
    $(`#page-${page}`).classList.add('active');
    $$('.nav-item[data-page]').forEach(x => x.classList.toggle('active', x.dataset.page === page));
    $('#pageTitle').textContent = page[0].toUpperCase() + page.slice(1);
    $('#pageSubtitle').textContent = subtitles[page] || '';
    $('#sidebar').classList.remove('open');
    if (page === 'scan') populateScanSelectors();
  }

  async function refresh() {
    state.user = await Store.user();
    state.classes = await Store.classes();
    state.exams = await Store.exams();
    state.students = await Store.students();
    state.results = await Store.results();
    renderAll();
  }

  function renderAll() {
    const u = state.user || {};
    $('#userName').textContent = u.full_name || 'Teacher';
    $('#userEmail').textContent = u.email || '';
    $('#userAvatar').textContent = (u.full_name || 'T')[0].toUpperCase();
    $('#welcomeTitle').textContent = `Good day, ${(u.full_name || 'Teacher').split(' ')[0]}.`;
    const modeBadge = $('#modeBadge');
    if (modeBadge) modeBadge.textContent = 'GradeDock · Exam editor v2';
    renderDashboard();
    renderClasses();
    renderExams();
    renderArchives();
    renderResults();
    renderAnalytics();
    renderSettings();
    populateScanSelectors();
  }

  function emptyMini(heading, text) {
    return `<div class="empty-mini"><strong>${heading}</strong><span>${text}</span></div>`;
  }

  function renderDashboard() {
    const avg = state.results.length
      ? Math.round(state.results.reduce((a, b) => a + Number(b.percentage || 0), 0) / state.results.length)
      : 0;

    $('#statGrid').innerHTML = [
      ['Classes', state.classes.filter(c => !c.is_archived).length, '▦'],
      ['Exams', state.exams.filter(e => !e.is_archived).length, '▤'],
      ['Scanned papers', state.results.length, '⌗'],
      ['Average score', `${avg}%`, '↗']
    ].map(([label, value, icon]) => `
      <div class="stat-card"><span class="stat-icon">${icon}</span><div><small>${label}</small><strong>${value}</strong></div></div>
    `).join('');

    $('#recentExams').innerHTML = state.exams.filter(e => !e.is_archived).slice(0, 4).map(e => examRow(e, true)).join('') ||
      emptyMini('No exams yet', 'Create your first assessment.');

    $('#recentResults').innerHTML = state.results.slice(0, 5).map(r => `
      <div class="result-mini"><div><strong>${esc(r.student_name || 'Unnamed student')}</strong><small>${esc(examTitle(r.exam_id))} • ${esc(resultClassLabel(r))}</small></div><b>${r.score}/${r.total_items}</b></div>
    `).join('') || emptyMini('No results yet', 'Scan a paper to generate your first score.');
  }

  function renderClasses() {
    const q = ($('#classSearch')?.value || '').toLowerCase();
    const list = state.classes.filter(c => !c.is_archived).filter(c => `${classLabel(c)} ${c.grade_level || ''} ${c.school_year || ''}`.toLowerCase().includes(q));

    $('#classesGrid').innerHTML = list.map(c => {
      const scans = state.results.filter(r => r.class_id === c.id).length;
      const students = state.students.filter(s => s.class_id === c.id).length;
      return `
        <article class="class-card" data-class="${c.id}">
          <div class="class-color"></div>
          <span class="kicker">GRADE ${esc(c.grade_level || '—')}</span>
          <h3>${esc(classLabel(c))}</h3>
          <p>${esc(c.school_year || 'School year not set')}</p>
          <div class="class-meta"><span>${students} student${students === 1 ? '' : 's'}</span><span>${scans} result${scans === 1 ? '' : 's'}</span></div>
          <div class="gd-flex-buttons"><button class="btn btn-soft" data-open-class="${c.id}">Open class</button><button class="btn btn-soft" data-archive-class="${c.id}">Archive</button></div>
        </article>`;
    }).join('') || `<div class="empty-state"><span>▦</span><h4>No classes found</h4><p>Create a grade level and section to organize scan results.</p></div>`;

    $$('[data-open-class]').forEach(b => b.onclick = () => openClass(b.dataset.openClass));
    $$('[data-archive-class]').forEach(b => b.onclick = () => archiveItem('classes', b.dataset.archiveClass));
  }

  const examActionIcons={"edit":"<path d=\"m14 5 5 5M4 20l4.5-1 12-12a2 2 0 0 0-4.5-4.5l-12 12L4 20Z\"/>","design":"<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><path d=\"M9 3v18M9 9h12M15 9v12\"/>","download":"<path d=\"M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4\"/>","key":"<circle cx=\"8\" cy=\"8\" r=\"5\"/><path d=\"m11.5 11.5 9 9M16 16l2-2m1 5 2-2\"/>","scan":"<path d=\"M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M3 12h18\"/>","archive":"<rect x=\"3\" y=\"3\" width=\"18\" height=\"5\" rx=\"1\"/><path d=\"M5 8v12h14V8m-9 5h4\"/>","delete":"<path d=\"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7\"/>","pdf":"<path d=\"M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 13h8M8 17h6\"/>","image":"<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"2\"/><circle cx=\"8\" cy=\"8\" r=\"1.5\"/><path d=\"m3 17 6-6 4 4 3-3 5 5\"/>"};
  function examActionIcon(name){return '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'+examActionIcons[name]+'</svg>';}
  function examActionButton(exam,action,icon,label,extra=''){
    return `<button type="button" class="mini-action exam-icon-action ${extra}" data-${action}="${esc(exam.id)}" title="${esc(label)}" aria-label="${esc(label)}">${examActionIcon(icon)}</button>`;
  }
  function chooseAnswerSheetFormat(id){
    const exam=state.exams.find(e=>e.id===id);if(!exam)return;
    modal(`<div class="modal-head"><div><h3>Download answer sheet</h3><p>${esc(exam.title)} · Choose your file format.</p></div><button class="icon-btn" data-close-modal aria-label="Close">✕</button></div>
      <div class="exam-format-options"><button type="button" id="examFormatPdf" class="exam-format-option"><span class="exam-format-icon">${examActionIcon('pdf')}</span><span><strong>PDF document</strong><small>Best for printing at actual size</small></span></button><button type="button" id="examFormatPng" class="exam-format-option"><span class="exam-format-icon">${examActionIcon('image')}</span><span><strong>PNG image</strong><small>Best for sharing or image testing</small></span></button></div>
      <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button></div>`);
    $('#examFormatPdf').onclick=()=>{closeModal();downloadSheetPdf(id);};
    $('#examFormatPng').onclick=()=>{closeModal();downloadSheetPng(id);};
  }
  function examRow(exam, compact = false) {
    const count = state.results.filter(r => r.exam_id === exam.id).length;
    return `
      <div class="exam-row">
        <div class="exam-icon">${exam.question_count}</div>
        <div class="exam-main"><strong>${esc(exam.title)}</strong><small>${exam.question_count} items • ${window.GradeDockSheet.choicesLabel(exam)} • ${count} scan${count === 1 ? '' : 's'}</small></div>
        ${compact ? '' : (isUnfinishedLayoutCopy(exam)?'<span class="muted">Custom layout not saved — open designer</span>':'')}
        <div class="row-actions exam-actions" role="group" aria-label="Exam actions">
          ${examActionButton(exam,'edit-exam','edit','Edit exam')}
          ${examActionButton(exam,'design-sheet','design','Design answer sheet')}
          ${examActionButton(exam,'download-sheet','download','Download answer sheet (PDF or PNG)','sheet-download-action')}
          ${examActionButton(exam,'manage-key','key','Set / update answer key')}
          ${examActionButton(exam,'scan-exam','scan','Scan papers')}
          ${compact ? '' : examActionButton(exam,'archive-exam','archive','Archive exam')+examActionButton(exam,'delete-exam','delete','Delete exam','danger-action')}
        </div>
      </div>`;
  }

  function bindExamRowActions() {
    $$('[data-edit-exam]').forEach(b => b.onclick = () => editAvailableExam(b.dataset.editExam));
    $$('[data-design-sheet]').forEach(b => b.onclick = () => openDesigner(b.dataset.designSheet));
    $$('[data-download-sheet]').forEach(b => b.onclick = () => chooseAnswerSheetFormat(b.dataset.downloadSheet));
    $$('[data-sheet-pdf]').forEach(b => b.onclick = () => downloadSheetPdf(b.dataset.sheetPdf));
    $$('[data-sheet-png]').forEach(b => b.onclick = () => downloadSheetPng(b.dataset.sheetPng));
    $$('[data-manage-key]').forEach(b => b.onclick = () => manageExamKey(b.dataset.manageKey));
    $$('[data-delete-exam]').forEach(b => b.onclick = () => confirmDeleteExam(b.dataset.deleteExam));
    $$('[data-archive-exam]').forEach(b => b.onclick = () => archiveItem('exams', b.dataset.archiveExam));
    $$('[data-scan-exam]').forEach(b => b.onclick = () => {
      go('scan');
      $('#scanExam').value = b.dataset.scanExam;
      $('#scanStatusText').textContent = 'Choose the section that this paper belongs to, then scan it.';
    });
  }

  // A copied layout stays a draft until Save. Never insert a copy with null geometry.
  function isUnfinishedLayoutCopy(exam) {
    return !exam.sheet_layout && /\(new layout\)/i.test(String(exam.title||''));
  }
  function verifySavedLayout(exam, design) {
    const actual=exam?.sheet_layout;
    if (!actual || actual.examId !== design.examId || actual.formId !== design.formId ||
        !Array.isArray(actual.items) || actual.items.length !== design.items.length)
      throw Error('The custom layout was not saved. Please keep the designer open and retry Save.');
    return exam;
  }
  async function saveExistingLayout(id,design) {
    if(state.results.some(r=>r.exam_id===id)) throw Error('This exam has saved results. Create a new exam before changing its printed layout.');
    design.examId=id; design.formId=window.GradeDockDesigner.sign(design);
    const saved=verifySavedLayout(await Store.updateExam(id,{sheet_layout:design}),design);
    state.exams=state.exams.map(e=>e.id===id?saved:e);
    try { await refresh(); } catch(err) { console.warn('Layout saved; list refresh failed',err); }
    toast('Layout saved. Download the matching PDF or image from Exams.');
  }
  function openCopyDesigner(exam,draft) {
    const id=crypto.randomUUID(), title=exam.title+' (new layout)';
    const copyExam={id,title,question_count:exam.question_count,choice_count:exam.choice_count,tf_items:exam.tf_items||[],id_items:exam.id_items||[],manual_groups:groupsOf(exam)};
    window.GradeDockDesigner.open(copyExam,{
      draft,
      save:async design=>{
        design.examId=id; design.formId=window.GradeDockDesigner.sign(design);
        const key=await Store.examKey(exam.id);
        let saved, keyError='';
        try { saved=await Store.createExam({...copyExam,sheet_layout:design},key); }
        catch(err) { if(!err.createdExam)throw err; saved=err.createdExam; keyError=err.message; }
        verifySavedLayout(saved,design);
        state.exams=[saved,...state.exams.filter(e=>e.id!==id)];
        try { await refresh(); } catch(err) { console.warn('Copy saved; list refresh failed',err); }
        toast(keyError?'Layout saved. Open the new exam to add its answer key.':'New exam and custom layout saved.',keyError?'warn':'ok');
        if(keyError)setTimeout(()=>showExamCreatedActions(saved,false,keyError),0);
      },
      close:()=>{}
    });
  }
  function groupsOf(exam){return Array.isArray(exam?.manual_groups)?exam.manual_groups:[];}
  function groupAt(exam,n){return groupsOf(exam).find(g=>n>=g.start&&n<=g.end);}
  function groupName(g){return g.type==='essay'?'Essay':'Problem Solving';}
  function groupRange(g){return g.start===g.end?String(g.start):g.start+'–'+g.end;}
  function requiredKey(exam,raw){return Array.from({length:Number(exam.question_count)},(_,i)=>groupAt(exam,i+1)?'Manual score':raw[i]||'');}
  function awardGroup(answers,g,score,saved=false){
    const max=g.end-g.start+1;if(!Number.isInteger(score)||score<0||score>max)throw Error('Invalid question score');
    const rows=answers.filter(a=>{const n=Number(saved?a.question_number:a.question);return n>=g.start&&n<=g.end;});
    if(rows.length!==max)throw Error('Missing point records for this question');
    rows.sort((a,b)=>Number(saved?a.question_number:a.question)-Number(saved?b.question_number:b.question));
    rows.forEach((a,i)=>{if(saved){a.is_correct=i<score;a.status='ok';a.student_answer=score+'/'+max;a.correct_answer='Manual score';}else{a.isCorrect=i<score;a.state='ok';a.answer=score+'/'+max;a.key='Manual score';a.manualGrade=true;}});
  }
  function groupScoreControls(exam,answers,saved=false){return groupsOf(exam).map(g=>{const max=g.end-g.start+1,rows=answers.filter(a=>Number(saved?a.question_number:a.question)>=g.start&&Number(saved?a.question_number:a.question)<=g.end),done=rows.length===max&&rows.every(a=>(saved?a.status:a.state)==='ok'),score=rows.filter(a=>saved?a.is_correct:a.isCorrect).length;
    return `<div class="gd-id-card" data-answer-chip="${g.start}"><div class="gd-id-head"><strong>${groupName(g)} · Items ${groupRange(g)}</strong><span>${max} point${max===1?'':'s'}</span></div><label>Score awarded<select data-${saved?'saved-group-score':'group-score'}="${g.start}"><option value="" disabled ${done?'':'selected'}>Select score</option>${Array.from({length:max+1},(_,i)=>`<option value="${i}" ${done&&i===score?'selected':''}>${i} / ${max}</option>`).join('')}</select></label><small>Check the student's written work using your own scoring criteria.</small></div>`;}).join('');}
  function physicalExam(exam){return exam.printed_exam?{...exam,manual_groups:[],...exam.printed_exam,sheet_layout:exam.sheet_layout}:exam;}
  function itemType(exam,n){return (exam.id_items||[]).map(Number).includes(n)?'id':(exam.tf_items||[]).map(Number).includes(n)?'tf':'mc';}
  function samePrintedItem(printed,exam,n){return !groupAt(printed,n)&&!groupAt(exam,n)&&n<=Number(printed.question_count)&&itemType(printed,n)===itemType(exam,n)&&JSON.stringify(window.GradeDockSheet.choicesFor(printed,n))===JSON.stringify(window.GradeDockSheet.choicesFor(exam,n));}
  function mergePrintedScan(result,printed,exam,key){
    if(!exam.printed_exam&&!groupsOf(exam).length)return result;
    const detected=new Map(result.answers.map(a=>[Number(a.question),a]));
    const answers=Array.from({length:Number(exam.question_count)},(_,i)=>{const n=i+1,old=detected.get(n);if(old&&samePrintedItem(printed,exam,n))return old;return {question:n,identification:itemType(exam,n)==='id',answer:'',key:key[i]||'',isCorrect:false,state:'low',manualOnly:true,crop:null};});
    const correct=answers.filter(a=>a.state==='ok'&&a.isCorrect).length,uncertain=answers.filter(a=>a.state!=='ok').length;
    return {...result,answers,total:answers.length,correct,uncertain,percentage:Math.round(correct/answers.length*10000)/100,confidence:Math.round((answers.length-uncertain)/answers.length*100),requiresIndividualReview:result.requiresIndividualReview||answers.some(a=>a.manualOnly)};
  }
  function confirmSavedSheet(manualCount) {
    return new Promise(resolve=>{
      const previous=document.activeElement, dialog=document.createElement('dialog');
      dialog.className='gd-sheet-confirm';
      dialog.setAttribute('aria-labelledby','gdSheetConfirmTitle');
      dialog.setAttribute('aria-describedby','gdSheetConfirmDescription');
      dialog.innerHTML=`<div class="gd-sheet-confirm-content"><div class="gd-sheet-confirm-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6"/><path d="m8 15 3 3 5-6"/></svg></div><button type="button" class="icon-btn gd-sheet-confirm-close" aria-label="Close">×</button><h3 id="gdSheetConfirmTitle">Use saved answer sheet?</h3><p id="gdSheetConfirmDescription">Your existing printed answer sheet will stay the same. Make sure unchanged question numbers still match the paper.</p><div class="gd-sheet-confirm-note"><strong>Manual checking required</strong><p>${manualCount} question${manualCount===1?'':'s'} will need manual checking, including added or changed questions and written questions. Their points will be included in the final score.</p></div><div class="gd-sheet-confirm-actions"><button type="button" class="btn btn-soft" data-sheet-cancel autofocus>Cancel</button><button type="button" class="btn btn-primary" data-sheet-accept>Use saved sheet</button></div></div>`;
      let settled=false;
      const finish=accepted=>{if(settled)return;settled=true;if(dialog.open)dialog.close();dialog.remove();previous?.focus?.();resolve(accepted);};
      dialog.querySelector('[data-sheet-cancel]').onclick=()=>finish(false);
      dialog.querySelector('.gd-sheet-confirm-close').onclick=()=>finish(false);
      dialog.querySelector('[data-sheet-accept]').onclick=()=>finish(true);
      dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
      dialog.addEventListener('close',()=>finish(false));
      document.body.append(dialog);
      try{dialog.showModal();}catch(err){dialog.remove();settled=true;resolve(false);}
    });
  }

  async function editAvailableExam(id){
    try{
      const original=await Store.examById(id), oldKey=await Store.examKey(id), S=window.GradeDockSheet,D=window.GradeDockDesigner;
      const labels={mc:'Multiple Choice',tf:'True or False',id:'Identification'};
      const addLabels={...labels,ps:'Problem Solving',essay:'Essay'};const written=t=>t==='ps'||t==='essay';let addType='mc',addCount=1,addPoints=2;
      const fields=Array.from({length:Number(original.question_count)},(_,i)=>({type:itemType(original,i+1),key:oldKey[i]||''}));
      let title=original.title,choices=Number(original.choice_count),keep=true,busy=false,groups=groupsOf(original).map(g=>({...g}));const at=n=>groups.find(g=>n>=g.start&&n<=g.end);
      const expected={title:original.title,question_count:original.question_count,choice_count:original.choice_count,tf_items:original.tf_items,id_items:original.id_items,sheet_layout:original.sheet_layout??null,printed_exam:original.printed_exam??null,manual_groups:groupsOf(original)};
      const payload=()=>({title:title.trim(),question_count:fields.length,choice_count:choices,tf_items:fields.flatMap((f,i)=>f.type==='tf'?[i+1]:[]),id_items:fields.flatMap((f,i)=>f.type==='id'?[i+1]:[]),manual_groups:groups});
      const key=()=>fields.map((f,i)=>at(i+1)?'Manual score':String(f.key||'').trim());
      const choicesFor=f=>f.type==='tf'?['T','F']:Array.from({length:choices},(_,i)=>String.fromCharCode(65+i));
      const valid=()=>title.trim()&&fields.length>=5&&fields.length<=50&&fields.every((f,i)=>at(i+1)||!f.key||(f.type==='id'?f.key.length<=500&&f.key.split('|').every(x=>x.trim()):choicesFor(f).includes(f.key)));
      async function saveRevision(design){
        if(busy)return;busy=true;
        try{
          const p=payload(), response=await Store.reviseExam(original.id,crypto.randomUUID(),p,keep,design,key(),expected);
          const saved=Array.isArray(response)?response[0]:response;if(!saved?.id)throw Error('Exam update response could not be verified. Refresh the exam list before retrying.');
          closeModal();await refresh();toast(saved.id===original.id?'Exam updated':'Revised exam created; previous results preserved');
          showExamCreatedActions(saved,key().every(Boolean));
        }finally{busy=false;}
      }
      function render(){
        modal(`<div class="modal-head"><div><span class="kicker">GRADEDOCK / EXAMS</span><h3>Edit Exam</h3><p>Change question types, item count and answer key. Previous results are preserved in the original exam.</p></div><button class="icon-btn" data-close-modal>✕</button></div>
        <div class="form-stack"><label>Exam title<input id="revTitle" value="${esc(title)}"></label><label>Multiple-choice options<select id="revChoices"><option value="4" ${choices===4?'selected':''}>A–D</option><option value="5" ${choices===5?'selected':''}>A–E</option></select></label>
        <div class="rev-summary"><strong>Exam structure</strong><span>${fields.length}/50 points</span></div>
        <div class="rev-add-card"><strong>Add questions</strong><div class="form-grid two"><label>Question type<select id="revAddType">${Object.entries(addLabels).map(([k,l])=>`<option value="${k}" ${k===addType?'selected':''}>${l}</option>`).join('')}</select></label><label>Number of questions<input id="revAddCount" type="number" min="1" max="50" step="1" value="${addCount}"></label></div>
        <div id="revPointsRow" ${written(addType)?'':'hidden'}><label>Points per question<input id="revAddPoints" type="number" min="1" max="50" step="1" value="${addPoints}"></label></div>
        <div class="rev-add-footer"><small id="revAddPreview" aria-live="polite"></small><button id="revAdd" type="button" class="btn btn-primary">＋ Add questions</button></div></div>
        <div class="rev-type-summary">${Object.entries(addLabels).map(([t,label])=>{const gs=groups.filter(g=>g.type===t);const count=written(t)?gs.length:fields.filter((f,i)=>!at(i+1)&&f.type===t).length;const points=written(t)?gs.reduce((sum,g)=>sum+g.end-g.start+1,0):count;return count?`<div><span>${label}</span><small>${count} question${count===1?'':'s'}</small><b>${points} pt${points===1?'':'s'}</b></div>`:'';}).join('')}</div>
        <details class="rev-existing" id="revExisting"><summary>View / edit individual questions</summary><p class="muted">Change question types and answer keys. Remove questions from the end to preserve printed numbering.</p>
        <div class="rev-existing-list" id="revRows">${fields.map((f,i)=>{const g=at(i+1);if(g){if(g.start!==i+1)return '';return `<div class="rev-existing-row rev-group-row"><b>${groupRange(g)}</b><span>${groupName(g)}</span><small>${g.end-g.start+1} points · manual</small><button type="button" class="btn btn-soft" data-rev-remove-group="${g.start}" ${g.end!==fields.length||fields.length-(g.end-g.start+1)<5?'disabled':''} aria-label="Remove written question ${groupRange(g)}">×</button></div>`;}return `<div class="rev-existing-row"><b>${i+1}.</b><select data-rev-type="${i}" aria-label="Type of item ${i+1}">${Object.entries(labels).map(([k,l])=>`<option value="${k}" ${k===f.type?'selected':''}>${l}</option>`).join('')}</select>${f.type==='id'?`<input data-rev-key="${i}" maxlength="500" placeholder="Answer | alternative" value="${esc(f.key)}">`:`<select data-rev-key="${i}" aria-label="Key for item ${i+1}"><option value="">No key yet</option>${choicesFor(f).map(c=>`<option ${c===f.key?'selected':''}>${c}</option>`).join('')}</select>`}<button type="button" class="btn btn-soft" data-rev-remove="${i}" ${fields.length<=5||i!==fields.length-1?'disabled':''} aria-label="Remove item ${i+1}">×</button></div>`;}).join('')}</div></details>
        <div class="key-head"><strong>Which answer sheet will you use?</strong></div>
        <label class="toggle-row"><div><strong>Use saved answer sheet</strong><small>Keep the original printout. New or changed items are checked manually.</small></div><input type="radio" name="revSheet" value="keep" ${keep?'checked':''}></label>
        <label class="toggle-row"><div><strong>Generate a new answer sheet</strong><small>Customize and print a sheet matching all revised questions.</small></div><input type="radio" name="revSheet" value="new" ${keep?'':'checked'}></label>
        <p class="muted" id="revNote"></p><p id="revError" role="alert" style="color:#b91c1c"></p></div><div class="modal-actions"><button class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" id="revSave">${keep?'Save changes':'Design new sheet'}</button></div>`);
        const updateNote=()=>{const p=payload(),old=physicalExam(original),n=fields.filter((_,i)=>!at(i+1)&&!samePrintedItem(old,p,i+1)).length;const manual=groups.length+n;$('#revNote').textContent=keep?manual+' question(s) require manual checking on the saved sheet. Blank answer keys can be completed later.':'Print the new sheet before scanning. Written questions are graded manually.';$('#revSave').textContent=keep?'Save changes':'Design new sheet';};
        $('#revTitle').oninput=e=>title=e.target.value;
        $('#revChoices').onchange=e=>{choices=+e.target.value;fields.forEach(f=>{if(f.type==='mc'&&!choicesFor(f).includes(f.key))f.key='';});render();};
        $$('[data-rev-type]').forEach(e=>e.onchange=()=>{const f=fields[+e.dataset.revType];f.type=e.value;f.key='';render();});
        $$('[data-rev-key]').forEach(e=>e.oninput=()=>fields[+e.dataset.revKey].key=e.value);
        $$('[data-rev-remove]').forEach(e=>e.onclick=()=>{if(fields.length>5&&+e.dataset.revRemove===fields.length-1&&!at(fields.length)&&confirm('Remove the last item? Other printed question numbers will remain unchanged.')){fields.pop();render();}});
        const updateAdd=()=>{const pts=written(addType)?addPoints:1,total=addCount*pts,valid=Number.isInteger(addCount)&&addCount>0&&Number.isInteger(pts)&&pts>0&&fields.length+total<=50;$('#revPointsRow').hidden=!written(addType);$('#revAddPreview').textContent=valid?`${addCount} question${addCount===1?'':'s'} · ${total} point${total===1?'':'s'} · Items ${fields.length+1}–${fields.length+total}`:'Enter valid counts within the 50-point limit.';$('#revAdd').disabled=!valid;return valid;};
        $('#revAddType').onchange=ev=>{addType=ev.target.value;updateAdd();};
        $('#revAddCount').oninput=ev=>{addCount=Number(ev.target.value);updateAdd();};
        $('#revAddPoints').oninput=ev=>{addPoints=Number(ev.target.value);updateAdd();};
        $('#revAdd').onclick=()=>{if(!updateAdd())return;const pts=written(addType)?addPoints:1;for(let i=0;i<addCount;i++){const start=fields.length+1;if(written(addType))groups.push({start,end:start+pts-1,type:addType});for(let j=0;j<pts;j++)fields.push({type:written(addType)?'id':addType,key:''});}addCount=1;render();};
        $$('[data-rev-remove-group]').forEach(el=>el.onclick=()=>{const g=groups.find(x=>x.start===Number(el.dataset.revRemoveGroup));if(g&&g.end===fields.length&&g.start-1>=5&&confirm('Remove this last written question and its points?')){fields.splice(g.start-1);groups=groups.filter(x=>x!==g);render();}});
        updateAdd();
        $$('[name="revSheet"]').forEach(e=>e.onchange=()=>{keep=e.value==='keep';updateNote();});
        $('#revSave').onclick=async()=>{if(busy)return;if(!valid()){$('#revError').textContent='Enter a title and valid question types and keys (5–50 items).';return;}if(keep){const p=payload(),old=physicalExam(original);const changed=fields.some((_,i)=>!samePrintedItem(old,p,i+1));const saveButton=$('#revSave');if(saveButton.disabled)return;saveButton.disabled=true;try{const manualCount=groups.length+fields.filter((_,i)=>!at(i+1)&&!samePrintedItem(old,p,i+1)).length;if(changed&&!(await confirmSavedSheet(manualCount))){saveButton.disabled=false;saveButton.focus();return;}await saveRevision(null);}catch(err){const note=$('#revError');if(note)note.textContent=Store.friendlyError(err);else toast(Store.friendlyError(err),'warn');saveButton.disabled=false;}}else{const p={...payload(),id:original.id};const design=D.defaults(p);D.open(p,{draft:design,save:async d=>{await saveRevision(d);},close:()=>{}});}};
        updateNote();
      }render();
    }catch(err){toast(Store.friendlyError(err),'warn');}
  }
  function openDesigner(id,draft) {
    const exam=state.exams.find(e=>e.id===id);if(!exam)return;
    if(exam.printed_exam){toast('This exam uses its previously printed sheet. Choose Edit Exam → Generate a new answer sheet to redesign it.','warn');return;}
    window.GradeDockDesigner.open(exam,{
      draft,
      save:design=>saveExistingLayout(id,design),
      copy:async design=>{setTimeout(()=>openCopyDesigner(exam,design),0);},
      close:()=>{}
    });
  }
  function renderExams() {
    const q = ($('#examSearch')?.value || '').toLowerCase();
    $('#examList').innerHTML = state.exams
      .filter(e => !e.is_archived)
      .filter(e => e.title.toLowerCase().includes(q))
      .map(e => examRow(e))
      .join('') || `<div class="empty-state"><span>▤</span><h4>No exams found</h4><p>Create an exam first to download its scanner-ready answer sheet. The correct answers can be added later.</p></div>`;
    bindExamRowActions();
  }

  // Use the roster in the same class: saved scans may contain only a typed name.
  function orderedResults(classId, examId) {
    const normalize = value => String(value || '').normalize('NFC').trim()
      .replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').toLocaleLowerCase('fil');
    const labels = ['Boys', 'Girls', 'Unspecified'];
    const roster = new Map();
    for (const student of state.students) {
      const key = JSON.stringify([student.class_id, normalize(student.full_name)]);
      const gender = normalize(student.gender);
      const group = ['male','m','boy','boys'].includes(gender) ? 0 :
        ['female','f','girl','girls'].includes(gender) ? 1 : 2;
      roster.set(key, roster.has(key) && roster.get(key) !== group ? 2 : group);
    }
    const collator = new Intl.Collator('fil', {sensitivity:'base', numeric:true});
    const sections = new Map();
    const byId = new Map(state.classes.map(c => [c.id,c]));
    for (const result of state.results) {
      if ((classId && result.class_id !== classId) || (examId && result.exam_id !== examId)) continue;
      const cls = byId.get(result.class_id);
      const title = cls ? classLabel(cls) : resultClassLabel(result);
      const id = result.class_id || JSON.stringify([result.grade_level,title]);
      if (!sections.has(id)) sections.set(id, {cls,title,count:0,groups:labels.map(label=>({label,rows:[]}))});
      const section = sections.get(id);
      const group = roster.get(JSON.stringify([result.class_id, normalize(result.student_name)])) ?? 2;
      section.groups[group].rows.push(result);
      section.count++;
    }
    for (const section of sections.values()) {
      section.groups = section.groups.filter(g=>g.rows.length);
      for (const group of section.groups) group.rows.sort((a,b)=>
        collator.compare(normalize(a.student_name), normalize(b.student_name)));
    }
    return [...sections.values()].sort((a,b)=>collator.compare(a.title,b.title));
  }

  function renderResults() {
    const classFilter = $('#resultClassFilter');
    const examFilter = $('#resultExamFilter');

    if (classFilter) {
      const current = classFilter.value;
      classFilter.innerHTML = '<option value="">All sections</option>' + state.classes.map(c =>
        `<option value="${c.id}">Grade ${esc(c.grade_level || '—')} • ${esc(classLabel(c))}</option>`
      ).join('');
      if (state.classes.some(c => c.id === current)) classFilter.value = current;
    }

    if (examFilter) {
      const current = examFilter.value;
      examFilter.innerHTML = '<option value="">All exams</option>' + state.exams.map(e =>
        `<option value="${e.id}">${esc(e.title)}</option>`
      ).join('');
      if (state.exams.some(e => e.id === current)) examFilter.value = current;
    }

    const sections = orderedResults(classFilter?.value, examFilter?.value);
    const html = sections.map(({cls,title,groups,count}) => {
      const grade = cls?.grade_level ? `Grade ${cls.grade_level}` : 'Section';
      return `
        <section class="panel results-section">
          <div class="panel-head"><div><span class="kicker">${esc(grade)}</span><h3>${esc(title)}</h3><p>${count} result${count === 1 ? '' : 's'} in this section</p></div></div>
          <div class="table-wrap"><table><thead><tr><th>Student</th><th>Exam</th><th>Score</th><th>Percentage</th><th>Review</th><th>Date</th><th>Actions</th></tr></thead><tbody>
            ${groups.map(({label,rows}) => `<tr><th scope="rowgroup" colspan="7" style="text-align:left;background:#eff6ff">${label}</th></tr>${rows.map(r => `<tr><td><strong>${esc(r.student_name || 'Unnamed student')}</strong></td><td>${esc(examTitle(r.exam_id))}</td><td><b>${r.score}/${r.total_items}</b></td><td>${r.percentage}%</td><td>${r.review_count ? `<span class="badge warn">${r.review_count} review</span>` : '<span class="badge good">Clear</span>'}</td><td>${new Date(r.created_at).toLocaleDateString()}</td><td><div class="result-actions"><button class="mini-action result-edit-btn" data-edit-result="${r.id}">Preview / Edit</button><button class="mini-action danger-action" data-delete-result="${r.id}">Delete</button></div></td></tr>`).join('')}`).join('')}
          </tbody></table></div>
        </section>`;
    }).join('');

    $('#resultsGroups').innerHTML = html || `<section class="panel"><div class="empty-state"><span>✓</span><h4>No results</h4><p>Scanned papers will be grouped here by section/class.</p></div></section>`;
    $$('[data-edit-result]').forEach(b => b.onclick = () => openResultEditor(b.dataset.editResult));
    $$('[data-delete-result]').forEach(b => b.onclick = () => openDeleteResult(b.dataset.deleteResult));
  }

  function openDeleteResult(resultId) {
    const result = state.results.find(r => r.id === resultId);
    if (!result) return;
    modal(`
      <div class="modal-head"><div><span class="kicker danger-text">DELETE RESULT</span><h3>${esc(result.student_name || 'Unnamed student')}</h3><p>${esc(examTitle(result.exam_id))} • ${esc(resultClassLabel(result))}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="delete-warning">This permanently deletes this student's saved score, answer details, and its stored scan image if one was saved.</div>
      <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button type="button" id="confirmDeleteResultBtn" class="btn btn-danger">Delete result</button></div>`);

    $('#confirmDeleteResultBtn').onclick = async () => {
      const btn = $('#confirmDeleteResultBtn');
      btn.disabled = true;
      btn.textContent = 'Deleting…';
      processModal('Deleting result…', `Removing ${result.student_name || 'this student'}'s saved scan result.`, '×');
      try {
        await Store.deleteResult(resultId);
        await refresh();
        successModal('Result deleted', `${result.student_name || 'The student'}'s scan result was removed.`);
      } catch (err) {
        closeModal();
        toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
      }
    };
  }

  async function openResultEditor(resultId) {
    const result = state.results.find(r => r.id === resultId);
    if (!result) return;
    const exam = state.exams.find(e => e.id === result.exam_id);
    const choiceCount = Number(exam?.choice_count || 4);

    modal(`
      <div class="modal-head"><div><span class="kicker">RESULT DETAILS</span><h3>${esc(result.student_name || 'Unnamed student')}</h3><p>${esc(examTitle(result.exam_id))} • ${esc(resultClassLabel(result))}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="result-editor-loading">Loading saved answers…</div>`);

    try {
      const saved = await Store.resultAnswers(resultId, true);
      if (!saved.length) throw new Error('No saved answer details were found for this result.');
      const answers = saved.map(a => ({
        question_number: Number(a.question_number),
        student_answer: a.student_answer || '',
        correct_answer: a.correct_answer || '',
        is_correct: Boolean(a.is_correct),
        status: a.status || 'ok',
        crop: a.crop || ''
      }));

      const answerRows = () => answers.filter(a=>!groupAt(exam,a.question_number)).map(a => {
        const options = ['', ...window.GradeDockSheet.choicesFor(exam, a.question_number)]
          .map(v => `<option value="${v}" ${v === a.student_answer ? 'selected' : ''}>${v || 'Blank'}</option>`).join('');
        return `<div class="saved-answer-row ${window.GradeDockSheet.isIdentification(exam,a.question_number) ? 'identification-saved-row' : ''} ${a.is_correct ? 'is-correct' : 'is-wrong'}">
          <b>${a.question_number}</b>
          ${window.GradeDockSheet.isIdentification(exam,a.question_number) ? `<div class="gd-saved-id">${a.crop?`<button type="button" class="gd-id-image" data-saved-zoom="${a.question_number}"><img src="${esc(a.crop)}" alt="Saved handwriting for item ${a.question_number}"><span>Tap to enlarge</span></button>`:'<small>Saved crop unavailable. Use the original paper.</small>'}<input type="text" maxlength="500" data-saved-answer="${a.question_number}" placeholder="Optional transcription" value="${esc(a.student_answer)}"><div class="gd-id-buttons"><button type="button" data-saved-grade="${a.question_number}" data-grade="correct" aria-pressed="${a.is_correct}">✓ Correct</button><button type="button" data-saved-grade="${a.question_number}" data-grade="incorrect" aria-pressed="${!a.is_correct}">✕ Incorrect</button></div></div>` : `<select data-saved-answer="${a.question_number}">${options}</select>`}
          <span>Key: <strong>${esc(a.correct_answer || '—')}</strong></span>
          <em data-saved-status="${a.question_number}">${window.GradeDockSheet.isIdentification(exam,a.question_number) ? (a.is_correct?'Correct':'Incorrect') : (a.student_answer ? (a.is_correct ? 'Correct' : 'Incorrect') : 'Blank')}</em>
        </div>`;
      }).join('');

      modal(`
        <div class="modal-head"><div><span class="kicker">RESULT DETAILS</span><h3>${esc(result.student_name || 'Unnamed student')}</h3><p>${esc(examTitle(result.exam_id))} • ${esc(resultClassLabel(result))}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
        <div class="result-editor-summary">
          <div><small>SCORE</small><strong id="savedResultScore">${result.score}/${result.total_items}</strong></div>
          <div><small>PERCENTAGE</small><strong id="savedResultPct">${result.percentage}%</strong></div>
          <div><small>SECTION</small><strong>${esc(resultClassLabel(result))}</strong></div>
        </div>
        <div class="result-editor-note">Preview every detected response below. Change any answer that the camera read incorrectly, then save.</div>
        <div class="saved-answer-grid">${answerRows()}${groupScoreControls(exam,answers,true)}</div>
        <div class="modal-actions result-editor-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button type="button" id="saveResultEditsBtn" class="btn btn-primary">Save answer changes</button></div>`);

      const recalc = () => {
        const score = answers.filter(a => a.is_correct).length;
        const pct = Math.round((score / answers.length) * 10000) / 100;
        $('#savedResultScore').textContent = `${score}/${answers.length}`;
        $('#savedResultPct').textContent = `${pct}%`;
      };

      $$('[data-saved-group-score]').forEach(el=>el.onchange=()=>{const g=groupsOf(exam).find(x=>x.start===Number(el.dataset.savedGroupScore));if(g&&el.value!==''){awardGroup(answers,g,Number(el.value),true);recalc();}});
      const savedManualGrade=(number,correct)=>{
        const a=answers.find(x=>x.question_number===number);if(!a)return;
        a.is_correct=Boolean(correct);a.status='ok';
        const btn=$(`[data-saved-grade="${number}"]`),row=btn?.closest('.saved-answer-row');if(!row)return;
        row.classList.toggle('is-correct',a.is_correct);row.classList.toggle('is-wrong',!a.is_correct);
        row.querySelector('[data-grade="correct"]').setAttribute('aria-pressed',String(a.is_correct));
        row.querySelector('[data-grade="incorrect"]').setAttribute('aria-pressed',String(!a.is_correct));
        row.querySelector('[data-saved-status]').textContent=a.is_correct?'Correct':'Incorrect';recalc();
      };
      $$('[data-saved-grade]').forEach(btn=>btn.onclick=()=>savedManualGrade(Number(btn.dataset.savedGrade),btn.dataset.grade==='correct'));
      // Use an independent native dialog here, so unsaved edits in the result editor survive zoom.
      $$('[data-saved-zoom]').forEach(btn=>btn.onclick=()=>{const a=answers.find(x=>x.question_number===Number(btn.dataset.savedZoom));if(a?.crop){const d=document.createElement('dialog');d.className='gd-id-native-zoom';d.innerHTML=`<div class="gd-id-zoom-body"><button class="btn btn-soft" type="button">Close</button><img src="${esc(a.crop)}" alt="Enlarged handwriting"></div>`;document.body.append(d);d.querySelector('button').onclick=()=>d.close();d.addEventListener('close',()=>d.remove(),{once:true});d.showModal();}});
      $$('[data-saved-answer]').forEach(sel => sel.onchange = () => {
        const answer = answers.find(a => a.question_number === Number(sel.dataset.savedAnswer));
        if (!answer) return;
        answer.student_answer = sel.value;
        if(window.GradeDockSheet.isIdentification(exam,answer.question_number))return; // text never changes a teacher's grade
        answer.status = sel.value ? 'ok' : 'blank';
        answer.is_correct = window.GradeDockSheet.matchesAnswer(sel.value,answer.correct_answer,window.GradeDockSheet.isIdentification(exam,answer.question_number));
        const row = sel.closest('.saved-answer-row');
        row.classList.toggle('is-correct', answer.is_correct);
        row.classList.toggle('is-wrong', !answer.is_correct);
        const status = row.querySelector(`[data-saved-status="${answer.question_number}"]`);
        if (status) status.textContent = answer.student_answer ? (answer.is_correct ? 'Correct' : 'Incorrect') : 'Blank';
        recalc();
      });

      $('#saveResultEditsBtn').onclick = async () => {
        const btn = $('#saveResultEditsBtn');
        btn.disabled = true;
        btn.textContent = 'Saving…';
        try {
          await Store.updateResultAnswers(resultId, answers);
          closeModal();
          await refresh();
          toast('Student answers and score updated');
        } catch (err) {
          btn.disabled = false;
          btn.textContent = 'Save answer changes';
          toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
        }
      };
    } catch (err) {
      modal(`
        <div class="modal-head"><div><span class="kicker">RESULT DETAILS</span><h3>${esc(result.student_name || 'Unnamed student')}</h3><p>${esc(examTitle(result.exam_id))} • ${esc(resultClassLabel(result))}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
        <div class="delete-warning">${esc(Store.friendlyError ? Store.friendlyError(err) : err.message)}</div>`);
    }
  }

  function renderAnalytics() {
    const avg = state.results.length
      ? Math.round(state.results.reduce((a, b) => a + Number(b.percentage || 0), 0) / state.results.length)
      : 0;
    const clear = state.results.filter(r => !r.review_count).length;

    $('#analyticsStats').innerHTML = [
      ['Average', `${avg}%`, '↗'],
      ['Results', state.results.length, '✓'],
      ['Clear scans', clear, '●'],
      ['Needs review', state.results.length - clear, '!']
    ].map(([label, value, icon]) => `<div class="stat-card"><span class="stat-icon">${icon}</span><div><small>${label}</small><strong>${value}</strong></div></div>`).join('');

    const byExam = state.exams.map(e => {
      const rs = state.results.filter(r => r.exam_id === e.id);
      const average = rs.length ? Math.round(rs.reduce((x, y) => x + Number(y.percentage || 0), 0) / rs.length) : 0;
      return { e, average, n: rs.length };
    }).filter(x => x.n);

    $('#examBars').innerHTML = byExam.map(x => `
      <div class="bar-row"><div><strong>${esc(x.e.title)}</strong><small>${x.n} result${x.n === 1 ? '' : 's'}</small></div><div class="bar-track"><i style="width:${x.average}%"></i></div><b>${x.average}%</b></div>
    `).join('') || emptyMini('No analytics yet', 'Scan answer sheets to build performance data.');

    const buckets = [['90–100', 0], ['80–89', 0], ['70–79', 0], ['Below 70', 0]];
    state.results.forEach(r => {
      const p = Number(r.percentage);
      if (p >= 90) buckets[0][1]++;
      else if (p >= 80) buckets[1][1]++;
      else if (p >= 70) buckets[2][1]++;
      else buckets[3][1]++;
    });
    $('#distribution').innerHTML = buckets.map(([label, n]) => `<div class="dist-row"><span>${label}</span><div class="dots">${Array.from({ length: n }, () => '<i></i>').join('')}</div><b>${n}</b></div>`).join('');

    const analysisExam = $('#itemAnalysisExam');
    const analysisClass = $('#itemAnalysisClass');
    if (analysisExam) {
      const current = analysisExam.value;
      analysisExam.innerHTML = '<option value="">Choose an exam…</option>' + state.exams.map(e => `<option value="${e.id}">${esc(e.title)}</option>`).join('');
      if (state.exams.some(e => e.id === current)) analysisExam.value = current;
    }
    if (analysisClass) {
      const current = analysisClass.value;
      analysisClass.innerHTML = '<option value="">All sections</option>' + state.classes.map(c => `<option value="${c.id}">Grade ${esc(c.grade_level || '—')} • ${esc(classLabel(c))}</option>`).join('');
      if (state.classes.some(c => c.id === current)) analysisClass.value = current;
    }
  }

  function renderSettings() {
    $('#profileName').value = state.user?.full_name || '';
    $('#profileSchool').value = state.user?.school_name || '';

    $('#connectionCard').innerHTML = `<div class="connection live"><strong>Supabase connected</strong><p>Exam designs, scores and checked answers sync to your account. New scan photos and handwriting crops are not uploaded.</p></div>`;
  }

  function newClass() {
    modal(`
      <div class="modal-head"><div><h3>Create class</h3><p>Create a grade level and section. The section is the class name shown throughout GradeDock.</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <form id="classForm" class="form-stack">
        <div class="form-grid two compact-grid">
          <label>Grade level<input name="grade_level" required placeholder="9"></label>
          <label>Section<input name="section" required placeholder="Cobalt"></label>
        </div>
        <label>School year<input name="school_year" placeholder="2026-2027"></label>
        <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary">Create class</button></div>
      </form>`);

    $('#classForm').onsubmit = async e => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(e.target));
      payload.name = payload.section;
      processModal('Creating class…', `Setting up ${payload.section || 'your class'} and saving it to GradeDock.`);
      try {
        await Store.createClass(payload);
        await refresh();
        successModal('Class created', `${payload.section || 'Your class'} is ready.`, payload.grade_level ? `Grade ${payload.grade_level}` : '');
      } catch (err) {
        closeModal();
        toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
      }
    };
  }

  function openClass(id) {
    const c = state.classes.find(x => x.id === id);
    const rows = state.results.filter(r => r.class_id === id).slice(0, 8);
    const students = state.students.filter(s => s.class_id === id);
    modal(`
      <div class="modal-head"><div><span class="kicker">GRADE ${esc(c?.grade_level || '—')}</span><h3>${esc(classLabel(c))}</h3><p>${esc(c?.school_year || 'School year not set')}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="class-summary-strip"><div><small>Saved results</small><strong>${state.results.filter(r => r.class_id === id).length}</strong></div><div><small>Section</small><strong>${esc(classLabel(c))}</strong></div></div>
      <div class="gd-roster-actions"><strong>Student roster (${students.length})</strong><button type="button" class="btn btn-primary" id="manageRosterBtn">Manage students</button></div>
      <div class="gd-roster-preview">${students.length ? students.slice(0, 6).map(s => `<span>${esc(s.full_name)}</span>`).join('') : '<small>No students added yet</small>'}</div>
      <div class="class-results-preview">
        ${rows.length ? rows.map(r => `<div class="class-result-row"><div><strong>${esc(r.student_name || 'Unnamed student')}</strong><small>${esc(examTitle(r.exam_id))}</small></div><b>${r.score}/${r.total_items}</b></div>`).join('') : emptyMini('No results yet', 'Select this section when scanning papers and its results will appear here.')}
      </div>`);
    $('#manageRosterBtn').onclick = () => manageRoster(id);
  }

  function archiveItem(kind, id) {
    const thing = (kind === 'classes' ? state.classes : state.exams).find(x => x.id === id);
    if (!thing) return;
    const label = kind === 'classes' ? classLabel(thing) : thing.title;
    modal(`<div class="gd-dialog"><h3>Archive ${kind === 'classes' ? 'class' : 'exam'}?</h3><p>${esc(label)} will move to Archives. Its existing results and data will be preserved. You can restore it later.</p><div class="modal-actions"><button class="btn btn-soft" data-close-modal>Cancel</button><button id="archiveYes" class="btn btn-primary">Archive</button></div></div>`);
    $('#archiveYes').onclick = async () => {
      try { await Store.setArchived(kind, id, true); closeModal(); await refresh(); toast('Moved to Archives'); }
      catch (e) { closeModal(); toast(Store.friendlyError(e), 'warn'); }
    };
  }

  async function restoreItem(kind, id) {
    try { await Store.setArchived(kind, id, false); await refresh(); toast('Restored successfully'); }
    catch (e) { toast(Store.friendlyError(e), 'warn'); }
  }

  function renderArchives() {
    const classes = state.classes.filter(c => c.is_archived);
    const exams = state.exams.filter(e => e.is_archived);
    $('#archivedClasses').innerHTML = classes.map(c => `<div class="gd-archive-row"><div><strong>${esc(classLabel(c))}</strong><small>Grade ${esc(c.grade_level || '—')} · ${state.students.filter(s => s.class_id === c.id).length} students</small></div><button class="btn btn-soft" data-restore-class="${c.id}">Restore class</button></div>`).join('') || emptyMini('No archived classes', 'Classes you archive will appear here.');
    $('#archivedExams').innerHTML = exams.map(e => `<div class="gd-archive-row"><div><strong>${esc(e.title)}</strong><small>${e.question_count} questions · ${state.results.filter(r => r.exam_id === e.id).length} saved results</small></div><button class="btn btn-soft" data-restore-exam="${e.id}">Restore exam</button></div>`).join('') || emptyMini('No archived exams', 'Exams you archive will appear here.');
    $$('[data-restore-class]').forEach(b => b.onclick = () => restoreItem('classes', b.dataset.restoreClass));
    $$('[data-restore-exam]').forEach(b => b.onclick = () => restoreItem('exams', b.dataset.restoreExam));
  }

  function manageRoster(classId) {
    const cls = state.classes.find(c => c.id === classId);
    const students = state.students.filter(s => s.class_id === classId).sort((a,b) => (({Male:0,Female:1,Unspecified:2})[a.gender] ?? 2) - (({Male:0,Female:1,Unspecified:2})[b.gender] ?? 2) || a.full_name.localeCompare(b.full_name));
    modal(`<div class="modal-head"><div><h3>Students · ${esc(classLabel(cls))}</h3><p>Add students individually or import an SF1 Excel file. Male and Female groups are detected automatically from SF1; no gender column is required.</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="gd-roster-top"><form id="addRosterForm" class="form-stack">
        <label>Student name<input name="name" required placeholder="Surname, First Name"></label>
        <div class="form-grid two compact-grid"><label>Gender<select name="gender"><option value="Male">Male</option><option value="Female">Female</option><option value="Unspecified">Unspecified</option></select></label><label>LRN (optional)<input name="lrn" placeholder="Optional"></label></div>
        <button class="btn btn-primary">+ Add student</button>
      </form><div class="gd-sf1-import"><strong>Import DepEd School Form 1 (SF1)</strong><p>Choose your SF1 Excel file. GradeDock reads the names, LRNs, and Male/Female entries automatically. Check the preview, then add the students to this class.</p><input id="gdSF1Input" type="file" accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"><small id="gdSF1Info" role="status" aria-live="polite">Select a file to preview the students.</small><div id="gdSF1Preview" class="gd-sf1-preview" hidden></div><button type="button" class="btn btn-primary" id="gdSF1Import" disabled>Import students</button><a class="gd-sf1-template-link" href="templates/GradeDock-Student-Import-Template.xlsx" download>Download a simple Excel template</a></div></div>
      <div class="gd-roster-heading">${students.length} students</div>
      <div class="student-list">${students.map((s,i) => `<div><small>${i+1}</small><div><strong>${esc(s.full_name)}</strong><small>${esc(s.gender)}${s.lrn ? ' · LRN '+esc(s.lrn) : ''}</small></div><div class="row-actions"><button class="mini-action" data-edit-student="${s.id}">Edit</button><button class="mini-action danger-action" data-remove-student="${s.id}">Delete</button></div></div>`).join('') || emptyMini('No students yet','Add names above to start your roster.')}</div>`);
    $('#addRosterForm').onsubmit = async ev => {
      ev.preventDefault(); const f = new FormData(ev.target);
      try { await Store.addStudents(classId, [{full_name:String(f.get('name')).trim(), gender:f.get('gender'), lrn:String(f.get('lrn')).trim()}]); await refresh(); manageRoster(classId); toast('Student added'); }
      catch(e) { toast(Store.friendlyError(e),'warn'); }
    };
    // Two-stage import: reading an Excel file never writes student records.
    // The teacher reviews the roster, then clicks Import to save it.
    let sf1Preview = null;
    const sf1File = $('#gdSF1Input');
    const sf1Button = $('#gdSF1Import');
    const sf1Info = $('#gdSF1Info');
    const sf1Panel = $('#gdSF1Preview');
    sf1File.onchange = async () => {
      sf1Preview = null;
      sf1Button.disabled = true;
      sf1Button.textContent = 'Import students';
      sf1Panel.hidden = true;
      sf1Panel.innerHTML = '';
      const file=sf1File.files?.[0];
      if(!file){sf1Info.textContent='Select an Excel file to preview students.';return;}
      sf1Info.textContent = `Reading ${file.name}…`;
      try {
        const parsed = await window.GradeDockRosterImport.read(file, students);
        const records=parsed.students;
        if(!records.length) throw new Error('No new student records found. Check whether these students are already in the class or whether the file contains a valid LRN and Name column.');
        const males=records.filter(x=>x.gender==='Male').length;
        const females=records.filter(x=>x.gender==='Female').length;
        const unspecified=records.filter(x=>x.gender==='Unspecified').length;
        const summaries=[`${males} male`,`${females} female`];
        if(unspecified)summaries.push(`${unspecified} unspecified`);
        sf1Info.textContent = `${parsed.format}: ${records.length} students detected (${summaries.join(', ')}). ${parsed.duplicates||0} existing/duplicate skipped.`;
        // Escape spreadsheet text before inserting it in the document.
        sf1Panel.innerHTML = `<div class="gd-sf1-summary"><strong>${records.length} students ready to import</strong><small>Male ${males} · Female ${females}${unspecified?' · Unspecified '+unspecified:''}</small></div>
          <div class="gd-sf1-preview-scroller"><table class="gd-sf1-table"><thead><tr><th>Name</th><th>Sex</th><th>LRN</th></tr></thead><tbody>${records.map(x=>`<tr><td>${esc(x.full_name)}</td><td>${esc(x.gender)}</td><td>${esc(x.lrn||'—')}</td></tr>`).join('')}</tbody></table></div>
          <small class="gd-sf1-review-note">Review before importing. These names have not yet been saved to GradeDock.</small>`;
        sf1Panel.hidden = false;
        sf1Preview = parsed;
        sf1Button.textContent = `Add ${records.length} students to ${cls?.section||'class'}`;
        sf1Button.disabled = false;
      } catch(e){
        sf1Info.textContent='Could not read this roster: '+(e.message||String(e));
        console.error('GradeDock SF1 preview:',e);
      }
    };
    sf1Button.onclick = async () => {
      if(!sf1Preview?.students?.length)return;
      const imported=sf1Preview.students;
      sf1Button.disabled = true;
      sf1File.disabled = true;
      sf1Button.textContent = 'Importing…';
      try {
        for(let i=0;i<imported.length;i+=40){
          await Store.addStudents(classId,imported.slice(i,i+40));
          sf1Info.textContent=`Saving ${Math.min(i+40,imported.length)} of ${imported.length} students…`;
        }
        await refresh();
        toast(`${imported.length} SF1 students added to ${cls?.section||'your class'}`);
        manageRoster(classId);
      } catch(e){
        sf1Info.textContent='Import failed: '+Store.friendlyError(e)+'. If some students were added, reopen the roster to review before retrying.';
        toast(Store.friendlyError(e),'warn');
        sf1Button.disabled=false;
        sf1Button.textContent = `Retry import`;
      } finally {sf1File.disabled=false;}
    };
    $$('[data-edit-student]').forEach(b => b.onclick = () => {
      const s = students.find(x => x.id === b.dataset.editStudent);
      modal(`<div class="modal-head"><h3>Edit student</h3><button class="icon-btn" data-close-modal>✕</button></div><form id="editStudentForm" class="form-stack"><label>Name<input name="full_name" required value="${esc(s.full_name)}"></label><label>Gender<select name="gender"><option value="Male" ${s.gender==='Male'?'selected':''}>Male</option><option value="Female" ${s.gender==='Female'?'selected':''}>Female</option><option value="Unspecified" ${s.gender==='Unspecified'?'selected':''}>Unspecified</option></select></label><label>LRN (optional)<input name="lrn" value="${esc(s.lrn || '')}"></label><div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary">Save</button></div></form>`);
      $('#editStudentForm').onsubmit = async ev => {ev.preventDefault();const f=new FormData(ev.target);try {await Store.editStudent(s.id,{full_name:String(f.get('full_name')).trim(),gender:f.get('gender'),lrn:String(f.get('lrn')).trim()||null});await refresh();manageRoster(classId);toast('Student updated');}catch(e){toast(Store.friendlyError(e),'warn');}};
    });
    $$('[data-remove-student]').forEach(b => b.onclick = () => {
      const id = b.dataset.removeStudent;
      modal(`<div class="gd-dialog"><h3>Delete student?</h3><p>This removes the student from the roster. Previously saved scan results remain unchanged.</p><div class="modal-actions"><button class="btn btn-soft" data-close-modal>Cancel</button><button class="btn btn-primary" id="confirmRemoveStudent">Delete student</button></div></div>`);
      $('#confirmRemoveStudent').onclick = async () => {try {await Store.deleteStudent(id);await refresh();manageRoster(classId);toast('Student removed');}catch(e){toast(Store.friendlyError(e),'warn');}};
    });
  }

  function newExam() {
    const D=window.GradeDockDesigner, S=window.GradeDockSheet;
    const labels={mc:'Multiple Choice',tf:'True or False',id:'Identification',ps:'Problem Solving',essay:'Essay'};
    const roman=['I','II','III','IV','V'];const written=s=>s.type==='ps'||s.type==='essay';const points=s=>written(s)?Number(s.points||2):1;
    let sections=[{type:'mc',count:40}], title='', choiceCount=4, step=1, key=[], active=0, keyMode='manual', layoutMode='auto', custom=null, busy=false, notice='';
    const total=()=>sections.reduce((n,s)=>n+Number(s.count||0)*points(s),0);
    const ranges=()=>{let n=0;return sections.map(s=>{const start=n+1,questionCount=Number(s.count)||0;n+=questionCount*points(s);return {...s,questionCount,count:questionCount*points(s),start,end:n}})};
    const payload=()=>({title:title.trim(),question_count:total(),choice_count:choiceCount,tf_items:ranges().filter(s=>s.type==='tf').flatMap(s=>Array.from({length:s.count},(_,i)=>s.start+i)),id_items:ranges().filter(s=>s.type==='id'||written(s)).flatMap(s=>Array.from({length:s.count},(_,i)=>s.start+i)),manual_groups:ranges().filter(written).flatMap(s=>Array.from({length:s.questionCount},(_,i)=>({start:s.start+i*points(s),end:s.start+(i+1)*points(s)-1,type:s.type})))});
    const valid=()=>title.trim()&&sections.every(s=>Number.isInteger(s.count)&&s.count>0&&Number.isInteger(points(s))&&points(s)>0)&&total()>=5&&total()<=50;
    const resetStructure=()=>{key=[];custom=null;notice='';};
    const effectiveKey=()=>requiredKey(payload(),key);const keyCount=()=>effectiveKey().filter(v=>String(v||'').trim()).length;
    const automatic=()=>D.auto(D.defaults(payload()),payload());
    const error=msg=>{const node=$('#wizError');if(node)node.textContent=msg;};
    const saveInput=()=>{const el=$('#wizTitle');if(el)title=el.value;};
    function render(){
      const p=payload(), rs=ranges(), multiple=sections.length>1;
      const part=(s,i)=>multiple?`Part ${roman[i]} · ${labels[s.type]}`:labels[s.type];
      const group=rs[active]||rs[0];
      const filled=keyCount();
      let content='';
      if(step===1){content=`<div class="wiz-intro"><h4>Exam setup</h4><p>Choose the question types and how many items each contains.</p></div><label class="wiz-label">Exam title<input id="wizTitle" maxlength="150" value="${esc(title)}" placeholder="e.g. Second Term Examination" autocomplete="off"></label><div class="wiz-section-title"><strong>Exam structure</strong><span>${sections.length} ${multiple?'sections':'section'}</span></div><div class="wiz-sections">${rs.map((s,i)=>`<section class="wiz-section">${multiple?`<div class="wiz-section-head"><strong>Part ${roman[i]}</strong><div><button type="button" data-wiz-move="${i}" data-dir="-1" ${i===0?'disabled':''} aria-label="Move section up">↑</button><button type="button" data-wiz-move="${i}" data-dir="1" ${i===sections.length-1?'disabled':''} aria-label="Move section down">↓</button><button type="button" data-wiz-remove="${i}" aria-label="Remove section">✕</button></div></div>`:''}<div class="wiz-section-fields"><label>Question type<select data-wiz-type="${i}">${Object.entries(labels).map(([t,l])=>`<option value="${t}" ${s.type===t?'selected':''} ${sections.some((x,j)=>j!==i&&x.type===t)?'disabled':''}>${l}</option>`).join('')}</select></label><label>${written(s)?'Questions':'Items'}<input type="number" min="1" max="50" step="1" data-wiz-count="${i}" value="${s.questionCount||''}"></label></div>${written(s)?`<label>Points per question<input type="number" min="1" max="50" step="1" data-wiz-points="${i}" value="${points(s)}"></label><small>Each question uses ${points(s)} consecutive item numbers. Write answers on separate paper.</small>`:''}${s.type==='mc'?`<label class="wiz-choice-label">Answer choices <span class="wiz-choice-buttons"><button type="button" data-wiz-choices="4" class="${choiceCount===4?'selected':''}">A–D</button><button type="button" data-wiz-choices="5" class="${choiceCount===5?'selected':''}">A–E</button></span></label>`:''}${multiple?`<small class="wiz-range" data-wiz-range="${i}">Items ${s.start}–${s.end}</small>`:''}</section>`).join('')}</div><button id="wizAdd" class="wiz-add" ${sections.length===5?'disabled':''}>＋ Add question type</button><div class="wiz-total"><span>Total items <small>5–50 items per exam</small></span><strong id="wizTotal">${total()}</strong></div>`;}
      if(step===2){content=`<div class="wiz-intro"><h4>Answer key</h4><p>Enter the answers now or skip this step and add them later.</p></div><div class="wiz-switch"><button data-wiz-mode="manual" class="${keyMode==='manual'?'selected':''}">Manual entry</button><button data-wiz-mode="excel" class="${keyMode==='excel'?'selected':''}" ${p.manual_groups.length?'disabled title="Use manual entry for grouped written questions"':''}>Import Excel</button></div>${keyMode==='manual'?`${multiple?`<div class="wiz-tabs">${rs.map((s,i)=>`<button data-wiz-tab="${i}" class="${active===i?'selected':''}">${esc(labels[s.type])}<small>${Array.from({length:s.count},(_,j)=>s.start+j).filter(n=>key[n-1]).length}/${s.count}</small></button>`).join('')}</div>`:''}<div class="wiz-section-title"><strong>${part(group,active)}</strong><span>Items ${group.start}–${group.end}</span></div>${written(group)?'<p class="wiz-hint">These questions are graded manually. No answer key is required.</p>':group.type==='id'?'<p class="wiz-hint">Use | between alternative acceptable answers.</p>':''}<div class="wiz-key-grid ${group.type==='id'?'written':''}">${Array.from({length:group.count},(_,j)=>{const n=group.start+j;if(written(group)){const g=groupAt(p,n);return g&&g.start===n?`<div class="wiz-key-row"><b>${groupRange(g)}</b><span>${groupName(g)} · ${g.end-g.start+1} points · Manual score</span></div>`:'';}return `<div class="wiz-key-row"><b>${n}</b>${group.type==='id'?`<input data-wiz-text="${n}" maxlength="500" value="${esc(key[n-1]||'')}" placeholder="Correct answer | alternative" aria-label="Answer ${n}">`:`<div class="wiz-bubbles">${S.choicesFor(p,n).map(v=>`<button data-wiz-key="${n}" data-value="${v}" class="${key[n-1]===v?'selected':''}" aria-pressed="${key[n-1]===v}">${v}</button>`).join('')}</div>`}<button class="wiz-clear" data-wiz-clear="${n}">Clear</button></div>`}).join('')}</div>`:`<div class="wiz-excel"><div class="wiz-excel-icon">XLSX</div><h4>Excel answer key</h4><p>Download the template for this exam, fill in the correct answers, and import the completed workbook.</p><button id="wizDownload" class="btn btn-soft">↓ Download template</button><button id="wizImport" class="btn btn-primary">↑ Import completed Excel</button><input id="wizFile" type="file" accept=".xlsx" hidden><small>${esc(notice||'The imported file must match the exam structure.')}</small></div>`}<div class="wiz-progress"><span id="wizKeyProgress">${filled}/${total()} answers completed</span><progress id="wizProgress" max="${total()}" value="${filled}"></progress></div>`;}
      if(step===3){let design=layoutMode==='custom'&&custom?custom:automatic();let issues=D.validate(design,p);content=`<div class="wiz-intro"><h4>Answer sheet</h4><p>Use the automatic layout or customize the printable sheet.</p></div><div class="wiz-layout-options"><button data-wiz-layout="auto" class="wiz-layout-option ${layoutMode==='auto'?'selected':''}"><span class="wiz-layout-icon">▦</span><strong>Automatic</strong><small>GradeDock arranges the answer regions.</small></button><button data-wiz-layout="custom" class="wiz-layout-option ${layoutMode==='custom'?'selected':''}"><span class="wiz-layout-icon">✎</span><strong>Custom design</strong><small>Resize and arrange answer regions.</small></button></div><div class="wiz-review"><div class="wiz-preview" id="wizPreview"></div><div class="wiz-summary"><h4>Exam summary</h4><strong>${esc(title)}</strong>${rs.map((s,i)=>`<div><span>${part(s,i)}</span><b>${s.count}</b></div>`).join('')}<div class="wiz-summary-total"><span>Total items</span><b>${total()}</b></div><p>${filled===total()?'Complete answer key':'Answer key: '+filled+'/'+total()+' completed'}</p>${layoutMode==='custom'?`<button id="wizDesign" class="btn btn-soft btn-block">${custom?'Edit custom design':'Open Answer Sheet Designer'}</button>`:''}<small class="${issues.length?'wiz-warning':'wiz-good'}">${issues.length?'Layout needs adjustment. Use Custom design.':'✓ Layout geometry valid · A4 portrait'}</small></div></div>`;}
      modal(`<div class="wiz-head"><div><span>GRADEDOCK / EXAMS</span><h3>Create Exam</h3></div><button class="icon-btn" data-close-modal aria-label="Close create exam">✕</button></div><nav class="wiz-steps" aria-label="Exam creation steps">${['Setup','Answer key','Answer sheet'].map((l,i)=>`<div class="${step===i+1?'current':step>i+1?'done':''}" ${step===i+1?'aria-current="step"':''}><i>${step>i+1?'✓':i+1}</i><span>${l}</span></div>`).join('<hr>')}</nav><div class="wiz-body">${content}<p id="wizError" role="alert" class="wiz-error"></p></div><footer class="wiz-footer"><span>Step ${step} of 3</span><div>${step===1?'<button class="btn btn-soft" data-close-modal>Cancel</button>':'<button id="wizBack" class="btn btn-soft">Back</button>'}${step===2?'<button id="wizSkip" class="btn btn-soft">Skip for now</button>':''}<button id="wizNext" class="btn btn-primary">${step===3?'Create Exam':'Next →'}</button></div></footer>`);
      const card=$('#modalHost .modal-card');card.classList.add('wiz-card');card.setAttribute('role','dialog');card.setAttribute('aria-modal','true');card.setAttribute('aria-label','Create Exam');
      const bind=(q,fn)=>{const el=$(q);if(el)el.onclick=fn;};
      function updateCount(){const n=total();$('#wizTotal').textContent=n;$('#wizTotal').classList.toggle('wiz-warning',n<5||n>50);ranges().forEach((s,i)=>{const el=$(`[data-wiz-range="${i}"]`);if(el)el.textContent=`Items ${s.start}–${s.end}`;});}
      if(step===1){$('#wizTitle').oninput=e=>title=e.target.value;$$('[data-wiz-count]').forEach(el=>el.oninput=()=>{sections[+el.dataset.wizCount].count=el.value===''?0:Math.max(0,Math.min(50,Math.floor(Number(el.value)||0)));resetStructure();updateCount()});$$('[data-wiz-points]').forEach(el=>el.oninput=()=>{sections[+el.dataset.wizPoints].points=Math.max(1,Math.min(50,Math.floor(Number(el.value)||1)));resetStructure();updateCount()});$$('[data-wiz-type]').forEach(el=>el.onchange=()=>{sections[+el.dataset.wizType].type=el.value;resetStructure();render()});$$('[data-wiz-choices]').forEach(el=>el.onclick=()=>{choiceCount=+el.dataset.wizChoices;resetStructure();render()});$$('[data-wiz-move]').forEach(el=>el.onclick=()=>{const i=+el.dataset.wizMove,j=i+Number(el.dataset.dir);if(j>=0&&j<sections.length){[sections[i],sections[j]]=[sections[j],sections[i]];resetStructure();render()}});$$('[data-wiz-remove]').forEach(el=>el.onclick=()=>{sections.splice(+el.dataset.wizRemove,1);resetStructure();render()});bind('#wizAdd',()=>{const type=['tf','id','ps','essay','mc'].find(t=>!sections.some(s=>s.type===t));if(type){sections.push({type,count:type==='ps'||type==='essay'?1:Math.max(1,Math.min(10,50-total())),points:2});resetStructure();render()}});}
      const updateProgress=()=>{const c=keyCount();$('#wizKeyProgress').textContent=`${c}/${total()} answers completed`;$('#wizProgress').value=c;ranges().forEach((r,i)=>{const t=$(`[data-wiz-tab="${i}"] small`);if(t)t.textContent=`${Array.from({length:r.count},(_,j)=>r.start+j).filter(n=>key[n-1]).length}/${r.count}`});};const updateRow=n=>{const el=$(`[data-wiz-clear="${n}"]`);if(!el)return;el.closest('.wiz-key-row').querySelectorAll('[data-wiz-key]').forEach(b=>{const selected=b.dataset.value===key[n-1];b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected))});const input=$(`[data-wiz-text="${n}"]`);if(input&&input.value!==key[n-1])input.value=key[n-1]||'';updateProgress();};
      if(step===2){$$('[data-wiz-mode]').forEach(el=>el.onclick=()=>{keyMode=el.dataset.wizMode;render()});$$('[data-wiz-tab]').forEach(el=>el.onclick=()=>{active=+el.dataset.wizTab;render()});$$('[data-wiz-key]').forEach(el=>el.onclick=()=>{key[+el.dataset.wizKey-1]=el.dataset.value;updateRow(+el.dataset.wizKey)});$$('[data-wiz-clear]').forEach(el=>el.onclick=()=>{key[+el.dataset.wizClear-1]='';updateRow(+el.dataset.wizClear)});$$('[data-wiz-text]').forEach(el=>el.oninput=()=>{key[+el.dataset.wizText-1]=el.value.trim();updateProgress()});bind('#wizDownload',async()=>{try{await window.GradeDockExcel.downloadTemplate(p,keyCount()===total()?key:[],state.user?.full_name||'Teacher');}catch(e){error(e.message)}});bind('#wizImport',()=>$('#wizFile').click());if($('#wizFile'))$('#wizFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{const x=await window.GradeDockExcel.importTemplate(file);if(x.questionCount!==p.question_count||x.choiceCount!==p.choice_count||S.formatTfItems(x.tfItems)!==S.formatTfItems(p.tf_items)||S.formatTfItems(x.idItems)!==S.formatTfItems(p.id_items))throw Error('The workbook does not match this exam. Download a fresh template or change the setup first.');key=x.answers;notice=`Imported ${x.answers.length} answers from ${file.name}`;render()}catch(err){error(err.message)}};bind('#wizSkip',()=>{if(key.some((v,i)=>v&&!groupAt(p,i+1))&&keyCount()!==total()&&!confirm('Skip the incomplete key? You can enter it after creating the exam.'))return;if(keyCount()!==total())key=[];else if(key.some((v,i)=>p.id_items.includes(i+1)&&v&&v.split('|').some(a=>!a.trim()))){error('Remove empty alternative answers before continuing.');return;}step=3;render()});}
      if(step===3){$$('[data-wiz-layout]').forEach(el=>el.onclick=()=>{layoutMode=el.dataset.wizLayout;render()});const design=layoutMode==='custom'&&custom?custom:automatic();const canvas=D.draw(p,design,0.7);canvas.setAttribute('aria-label','Answer sheet preview');$('#wizPreview').append(canvas);bind('#wizDesign',()=>{D.open({...p,id:'draft'},{draft:custom||automatic(),save:async d=>{custom=d;layoutMode='custom';},copy:async()=>{},close:()=>render()})});}
      bind('#wizBack',()=>{step--;render()});bind('#wizNext',async()=>{if(busy)return;if(step===1){saveInput();if(!valid()){error('Enter an exam title and valid item counts totaling 5–50.');return;}step=2;active=0;key=effectiveKey();if(p.manual_groups.length)keyMode='manual';render();return;}if(step===2){if(key.some((v,i)=>p.id_items.includes(i+1)&&v&&v.split('|').some(a=>!a.trim()))){error('Remove empty alternative answers.');return;}if(key.some((v,i)=>v&&!groupAt(p,i+1))&&keyCount()!==total()){error('Complete every answer, or choose Skip for now to add the key later.');return;}step=3;render();return;}const design=layoutMode==='custom'&&custom?custom:automatic();if(layoutMode==='custom'&&!custom){error('Open the designer and save your custom layout first.');return;}const issues=D.validate(design,p);if(issues.length){error(issues[0]);return;}busy=true;$('#wizNext').disabled=true;$('#wizNext').textContent='Creating…';try{const complete=keyCount()===total();const examId=crypto.randomUUID();design.examId=examId;design.formId=D.sign(design);const created=await Store.createExam({...p,id:examId,sheet_layout:design},complete?effectiveKey():[]);await refresh();showExamCreatedActions({...created,sheet_layout:design},complete);}catch(err){busy=false;if(err.createdExam){await refresh();showExamCreatedActions(err.createdExam,false,Store.friendlyError(err));return;}error(Store.friendlyError(err));const b=$('#wizNext');if(b){b.disabled=false;b.textContent='Create Exam'}}});
    }
    render();
  }


  function showExamCreatedActions(exam, hasKey = false, keyError = '') {
    if (!exam) return;
    modal(`
      <div class="modal-head"><div><span class="kicker">${keyError ? 'EXAM SAVED · KEY NEEDS ATTENTION' : 'EXAM READY'}</span><h3>${esc(exam.title)}</h3><p>${hasKey ? 'The exam and answer key are saved.' : 'The exam is saved. You can download the answer sheet now and add the correct answers later.'}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      ${keyError ? `<div role="alert" class="gd-key-save-warning"><strong>Answer key not saved</strong><p>${esc(keyError)}</p><small>After fixing Supabase, open Exams → Set / Update Answer Key. Do not create the exam again.</small></div>` : ''}
      <div class="exam-ready-body">
        <div class="exam-ready-summary"><strong>${exam.question_count} items</strong><span>${window.GradeDockSheet.choicesLabel(exam)} choices</span></div>
        <button id="createdDesigner" class="btn btn-primary btn-block">✎ Design Answer Sheet</button>
        <button id="createdDownloadSheetPdf" class="btn btn-primary btn-block">⇩ Download Answer Sheet PDF</button>
        <button id="createdDownloadSheetPng" class="btn btn-soft btn-block">⇩ Download Answer Sheet Image (PNG)</button>
        <button id="createdManageKey" class="btn btn-soft btn-block">✎ ${hasKey ? 'Update Answer Key' : 'Add Answer Key Later'}</button>
        <button id="createdScanPapers" class="btn btn-soft btn-block">⌗ Go to Scan Papers</button>
      </div>
      <div class="modal-actions exam-ready-actions"><button type="button" class="btn btn-soft" data-close-modal>Done</button></div>`);
    $('#createdDesigner').onclick = () => { closeModal(); openDesigner(exam.id); };
    $('#createdDownloadSheetPdf').onclick = () => downloadSheetPdf(exam.id);
    $('#createdDownloadSheetPng').onclick = () => downloadSheetPng(exam.id);
    $('#createdManageKey').onclick = () => manageExamKey(exam.id);
    $('#createdScanPapers').onclick = () => {
      closeModal();
      go('scan');
      populateScanSelectors();
      $('#scanExam').value = exam.id;
      $('#scanStatusText').textContent = 'Choose the section that this paper belongs to, then scan it.';
    };
  }

  async function loadDownloadExam(id) {
    const exam=await Store.examById(id);
    state.exams=state.exams.map(e=>e.id===id?exam:e);
    if (isUnfinishedLayoutCopy(exam)) {
      toast('Save this custom answer sheet first. The old template will not be downloaded.','warn');
      openDesigner(id);
      return null;
    }
    const printed=physicalExam(exam);
    if(printed.sheet_layout){
      const issues=window.GradeDockDesigner.validate(printed.sheet_layout,printed);
      if(issues.length)throw Error('Saved layout cannot be exported: '+issues[0]);
    }
    return printed;
  }

  async function downloadSheetPdf(id) {
    try {
      const exam=await loadDownloadExam(id);if(!exam)return;
      if(exam.sheet_layout) window.GradeDockDesigner.pdf(exam,exam.sheet_layout);
      else window.GradeDockSheet.downloadPdf(exam,state.user?.full_name||'Teacher');
      toast('Answer sheet PDF downloaded');
    }catch(err){toast(Store.friendlyError(err),'warn');}
  }

  async function downloadSheetPng(id) {
    try {
      const exam=await loadDownloadExam(id);if(!exam)return;
      if(exam.sheet_layout){
        const c=window.GradeDockDesigner.draw(exam,exam.sheet_layout,3);
        const blob=await new Promise(resolve=>c.toBlob(resolve,'image/png'));
        if(!blob)throw Error('Could not create the answer sheet image.');
        const a=document.createElement('a');a.href=URL.createObjectURL(blob);
        a.download=String(exam.title||'GradeDock').replace(/[^a-z0-9]+/gi,'-').slice(0,70)+'-Answer-Sheet.png';
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      }else window.GradeDockSheet.downloadPng(exam,state.user?.full_name||'Teacher');
      toast('Answer sheet PNG downloaded');
    }catch(err){toast(Store.friendlyError(err),'warn');}
  }

  async function exportExamKey(id) {
    const exam = state.exams.find(x => x.id === id);
    if (!exam) return;
    try {
      if(groupsOf(exam).length)throw Error('Use manual answer-key entry for exams with grouped written questions.');
      const key = await Store.examKey(exam.id);
      await window.GradeDockExcel.downloadTemplate(exam, key, state.user?.full_name || 'Teacher');
      toast(key.length ? 'Answer key exported to Excel' : 'Blank answer-key template downloaded');
    } catch (err) { toast(err.message, 'warn'); }
  }

  async function manageExamKey(id) {
    const exam = state.exams.find(x => x.id === id);
    if (!exam) return;
    let currentKey = [];
    try { currentKey = requiredKey(exam,await Store.examKey(exam.id)); }
    catch (err) {
      toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
      return; // Do not pretend the key is empty when the table could not be read.
    }

    const manualGrid = () => Array.from({ length: Number(exam.question_count) }, (_, i) => {
      const current = currentKey[i] || '';
      const g=groupAt(exam,i+1);if(g)return `<div class="radio-key-row"><span class="radio-key-number">${i+1}</span><small>${groupName(g)} · manually scored</small><input type="hidden" data-manual-id-key="${i}" value="Manual score"></div>`;
      return `<div class="radio-key-row">
        <span class="radio-key-number">${i + 1}</span>
        <div class="key-radio-options" role="radiogroup" aria-label="Correct answer for item ${i + 1}">
          ${window.GradeDockSheet.isIdentification(exam,i+1) ? `<input type="text" maxlength="500" data-manual-id-key="${i}" placeholder="Correct answer | alternative" value="${esc(current)}">` : window.GradeDockSheet.choicesFor(exam,i+1).map(value => {
            return `<label class="key-radio-choice"><input type="radio" name="manual-key-${i}" data-manual-key-radio="${i}" value="${value}" ${current === value ? 'checked' : ''}><span>${value}</span></label>`;
          }).join('')}
        </div>
      </div>`;
    }).join('');

    const collectManualKey = () => Array.from({ length: Number(exam.question_count) }, (_, i) =>
      document.querySelector(`[data-manual-id-key="${i}"]`)?.value.trim() || document.querySelector(`[data-manual-key-radio="${i}"]:checked`)?.value || ''
    );

    modal(`
      <div class="modal-head"><div><span class="kicker">ANSWER KEY</span><h3>${esc(exam.title)}</h3><p>Enter the correct answers manually, or use the Excel template. A complete key is only required when you are ready to scan and score papers.</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="exam-ready-body key-manager-body">
        <div class="exam-ready-summary"><strong>${currentKey.length === Number(exam.question_count) && currentKey.every(Boolean) ? 'Key ready' : 'No complete key yet'}</strong><span>${exam.question_count} items • ${window.GradeDockSheet.choicesLabel(exam)}</span></div>
        <div class="manual-key-section">
          <div class="key-head"><strong>Manual answer key</strong><span class="muted">Choose one answer for every item, then save.</span></div>
          <div class="key-grid manual-key-grid">${manualGrid()}</div>
          <button id="saveManualKey" class="btn btn-primary btn-block">Save Manual Answer Key</button>
        </div>
        <div class="key-divider"><span>or use Excel</span></div>
        <button id="manageDownloadKey" class="btn btn-soft btn-block">⇩ Download Excel Answer-Key Template</button>
        <button id="manageUploadKey" class="btn btn-soft btn-block">⇧ Upload Completed Excel Key</button>
        <input id="manageKeyFile" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
      </div>
      <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Close</button></div>`);

    $('#saveManualKey').onclick = async () => {
      const key = collectManualKey();
      if((exam.id_items||[]).some(n=>key[n-1] && key[n-1].split("|").some(v=>!v.trim()))) {toast("Remove empty alternative answers from identification keys.", "warn");return;}
      if (key.length !== Number(exam.question_count) || key.some(x => !x)) {
        toast('Choose a correct answer for every item before saving the manual key.', 'warn');
        return;
      }
      try {
        await Store.replaceExamKey(exam.id, key);
        closeModal();
        await refresh();
        toast('Manual answer key saved');
      } catch (err) {
        toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
      }
    };

    if(groupsOf(exam).length){$('#manageDownloadKey').disabled=true;$('#manageUploadKey').disabled=true;$('#manageDownloadKey').title=$('#manageUploadKey').title='Use manual answer-key entry for exams with grouped written questions.';}
    $('#manageDownloadKey').onclick = async () => {
      try { await window.GradeDockExcel.downloadTemplate(exam, currentKey, state.user?.full_name || 'Teacher'); }
      catch (err) { toast(err.message, 'warn'); }
    };
    $('#manageUploadKey').onclick = () => $('#manageKeyFile').click();
    $('#manageKeyFile').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const imported = await window.GradeDockExcel.importTemplate(file);
        if (imported.answers.length !== imported.questionCount || imported.answers.some(x => !x)) {
          throw new Error('Complete every active Correct Answer row in the Excel file before uploading it.');
        }
        const layoutChanged = imported.questionCount !== Number(exam.question_count) || imported.choiceCount !== Number(exam.choice_count) || window.GradeDockSheet.formatTfItems(imported.tfItems) !== window.GradeDockSheet.formatTfItems(exam.tf_items) || window.GradeDockSheet.formatTfItems(imported.idItems) !== window.GradeDockSheet.formatTfItems(exam.id_items);
        if (layoutChanged) throw new Error('Use Edit Exam to change item counts or question types and select which printed sheet to use.');
        await Store.updateExam(exam.id, {
          question_count: imported.questionCount,
          choice_count: imported.choiceCount,
          ...((imported.tfItems.length || (exam.tf_items || []).length) ? {tf_items: imported.tfItems} : {}),
          ...((imported.idItems.length || (exam.id_items || []).length) ? {id_items: imported.idItems} : {}),
          ...(imported.title ? { title: imported.title } : {})
        });
        await Store.replaceExamKey(exam.id, imported.answers);
        closeModal();
        await refresh();
        toast(`Answer key saved: ${imported.questionCount} items detected from Excel`);
      } catch (err) { toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn'); }
      e.target.value = '';
    };
  }

  function confirmDeleteExam(id) {
    const exam = state.exams.find(x => x.id === id);
    if (!exam) return;
    const resultCount = state.results.filter(r => r.exam_id === id).length;
    modal(`
      <div class="modal-head"><div><span class="kicker danger-text">DELETE EXAM</span><h3>${esc(exam.title)}</h3><p>This permanently deletes the exam, its answer key, and ${resultCount} saved result${resultCount === 1 ? '' : 's'} linked to it.</p></div><button class="icon-btn" data-close-modal>✕</button></div>
      <div class="delete-warning">This action cannot be undone.</div>
      <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Cancel</button><button type="button" id="confirmDeleteExamBtn" class="btn btn-danger">Delete exam</button></div>`);
    $('#confirmDeleteExamBtn').onclick = async () => {
      const btn = $('#confirmDeleteExamBtn');
      btn.disabled = true;
      btn.textContent = 'Deleting...';
      processModal('Deleting exam…', `Removing ${exam.title} and its linked records.`, '×');
      try {
        await Store.deleteExam(id);
        await refresh();
        successModal('Exam deleted', `${exam.title} was removed from GradeDock.`);
      } catch (err) {
        closeModal();
        toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
      }
    };
  }

  function populateScanSelectors() {
    const classSelect = $('#scanClass');
    const examSelect = $('#scanExam');
    if (!classSelect || !examSelect) return;

    const currentClass = classSelect.value;
    const currentExam = examSelect.value;

    classSelect.innerHTML = '<option value="">Choose a section…</option>' + state.classes.filter(c => !c.is_archived).map(c =>
      `<option value="${c.id}">Grade ${esc(c.grade_level || '—')} • ${esc(classLabel(c))}</option>`
    ).join('');
    examSelect.innerHTML = '<option value="">Choose an exam…</option>' + state.exams.filter(e => !e.is_archived).map(e =>
      `<option value="${e.id}">${esc(e.title)}</option>`
    ).join('');

    if (state.classes.some(c => c.id === currentClass)) classSelect.value = currentClass;
    if (state.exams.some(e => e.id === currentExam)) examSelect.value = currentExam;
  }

  function scanContext() {
    const cls = state.classes.find(c => c.id === $('#scanClass').value);
    const exam = state.exams.find(e => e.id === $('#scanExam').value);
    return { cls, exam };
  }

  function requireScanContext() {
    const { cls, exam } = scanContext();
    if (!cls) { toast('Select the section/class first.', 'warn'); return null; }
    if (!exam) { toast('Select the exam before scanning.', 'warn'); return null; }
    return { cls, exam };
  }

  function scanPreviewPanel() { return $('.scan-preview-panel'); }

  // Load the pinned optional OpenCV build only when a teacher scans.
  let cvRequested=false;
  function prepareScanEngine(){
    if(cvRequested)return;
    cvRequested=true;
    const script=document.createElement('script');
    script.async=true;script.src='https://docs.opencv.org/4.10.0/opencv.js';
    script.onload=()=>{
      const cv=window.cv;
      if(cv&&typeof cv.then==='function')cv.then(m=>{window.GradeDockCV=m;}).catch(()=>{});
      else if(cv&&typeof cv.Mat==='function')window.GradeDockCV=cv;
    };
    script.onerror=()=>{}; // Local JS correction stays available without a CDN.
    document.head.appendChild(script);
  }

  // Image edits share the same result object as the review list and save path.
  function editableDiagnosticRows(source,scan){
    if(!source?.diagnostics||!scan||scan.diagnostics!==source.diagnostics)return [];
    return source.diagnostics.rows.filter(row=>row.bubbles.length&&scan.answers.some(a=>a.question===row.question&&!a.identification&&!a.manualOnly));
  }

  function findImageBubble(rows,x,y,scale){
    let hit=null,nearest=Infinity;
    for(const row of rows)for(const bubble of row.bubbles){
      const p=bubble.location;if(!p)continue;
      const distance=Math.hypot(x-p.x,y-p.y);
      const radius=Math.max(p.r+5,Math.min(30,14/Math.max(.1,scale)));
      if(distance<=radius&&distance<nearest){nearest=distance;hit={question:row.question,choice:bubble.choice};}
    }
    return hit;
  }

  function applyImageAnswer(scan,source,question,choice){
    if(!editableDiagnosticRows(source,scan).some(row=>row.question===question))return null;
    const answer=scan.answers.find(a=>a.question===question);
    const choices=window.GradeDockSheet.choicesFor(scan.exam,question);
    if(choice!==''&&!choices.includes(choice))return null;
    answer.answer=choice;answer.state='ok';answer.tentative=false;answer.teacherEdited=true;
    answer.isCorrect=window.GradeDockSheet.matchesAnswer(choice,answer.key,false);
    return answer;
  }

  function selectImageAnswer(question,choice){
    const source=state.lastScanSource,scan=state.scan;
    const a=applyImageAnswer(scan,source,question,choice);
    if(!a)return;
    source.selectedQuestion=question;
    const sel=$(`[data-review="${question}"]`);
    if(sel){sel.value=a.answer;sel.dataset.teacherEdited='1';}
    const chip=$(`[data-answer-chip="${question}"]`);
    if(chip){
      chip.classList.remove('uncertain','needs-confirm','correct','wrong');
      chip.classList.add(a.isCorrect?'correct':'wrong');
      const status=chip.querySelector('[data-review-status]');
      if(status)status.textContent=a.answer?(a.isCorrect?'✓ Correct — teacher checked':'✕ Key: '+a.key):'Blank confirmed';
      chip.querySelector('[data-confirm-review]')?.remove();
    }
    recalcScan();
  }

  function updateImageEditTools(source,mode){
    const rows=editableDiagnosticRows(source,state.scan);
    const visible=mode==='diagnostic'&&rows.length>0;
    const tools=$('#scanImageEditTools'),select=$('#scanImageQuestion'),choices=$('#scanImageChoices');
    tools.classList.toggle('hidden',!visible);
    $('#scanPhotoPreview').classList.toggle('editable-bubbles',visible);
    if(!visible)return;
    if(!rows.some(r=>r.question===source.selectedQuestion)){
      source.selectedQuestion=rows.find(r=>state.scan.answers.find(a=>a.question===r.question)?.state!=='ok')?.question||rows[0].question;
    }
    const value=String(source.selectedQuestion);
    const options=rows.map(r=>'<option value="'+r.question+'">Item '+r.question+'</option>').join('');
    if(select.dataset.items!==options){select.innerHTML=options;select.dataset.items=options;}
    select.value=value;
    const row=state.scan.answers.find(a=>a.question===source.selectedQuestion);
    const labels=window.GradeDockSheet.choicesFor(state.scan.exam,row.question);
    choices.innerHTML=[...labels,''].map(c=>{
      const selected=row.answer===c&&row.state==='ok';
      return '<button type="button" class="btn btn-soft scan-image-choice'+(selected?' selected':'')+'" data-image-choice="'+esc(c)+'" aria-pressed="'+selected+'">'+(c||'Blank')+'</button>';
    }).join('');
    $('#scanImageEditStatus').textContent='Item '+row.question+' · '+(row.answer||'Blank')+(row.state==='ok'?' — confirmed':' — needs review')+' · Score '+state.scan.correct+'/'+state.scan.total;
  }

  function diagnosticCanvas(source){
    const debug=source.diagnostics;
    if(!debug?.corrected)return null;
    const c=document.createElement('canvas');
    c.width=debug.corrected.width;c.height=debug.corrected.height;
    const ctx=c.getContext('2d');ctx.drawImage(debug.corrected,0,0);
    ctx.lineWidth=2.4;ctx.font='bold 11px system-ui';ctx.textAlign='center';
    for(const m of debug.markers){
      ctx.strokeStyle='#2563eb';ctx.strokeRect(m.x-19,m.y-19,38,38);
    }
    const activeScan=state.scan?.diagnostics===debug?state.scan:null;
    const current=new Map((activeScan?.answers||[]).filter(a=>!a.manualOnly&&!a.identification).map(a=>[a.question,a]));
    for(const original of debug.rows){
      const a=current.get(original.question),row=a?{...original,answer:a.answer,state:a.state,teacherEdited:a.teacherEdited}:original;
      for(const b of row.bubbles){
        const p=b.location;if(!p)continue;
        const chosen=row.answer===b.choice;
        ctx.strokeStyle=chosen?(row.state==='ok'?'#16a34a':'#d97706'):row.state==='multiple'&&b.score>.065?'#dc2626':'#2563eb';
        ctx.lineWidth=chosen?3.6:2;
        ctx.beginPath();ctx.arc(p.x,p.y,p.r+3,0,Math.PI*2);
        if(chosen&&row.state==='ok'){ctx.fillStyle='rgba(22,163,74,.16)';ctx.fill();}
        ctx.stroke();
        if(chosen||row.state==='multiple'){
          ctx.fillStyle=ctx.strokeStyle;ctx.fillText(b.choice+' '+Math.round(b.coverage*100)+'%'+(chosen&&row.teacherEdited?' ✓':''),p.x,p.y-p.r-5);
        }
      }
      const p=row.bubbles[0]?.location;
      if(p){ctx.textAlign='right';ctx.fillStyle=row.state==='ok'?'#166534':'#b45309';ctx.fillText(row.question+' · '+(row.answer||'—'),p.x-p.r-7,p.y+4);ctx.textAlign='center';}
    }
    return c;
  }

  function scanViewCanvas(source,mode){
    if(mode==='diagnostic')return diagnosticCanvas(source);
    if(mode==='corrected')return source.diagnostics?.corrected;
    if(mode==='normalized')return source.diagnostics?.normalized;
    if(mode==='enhanced')return source.enhancedCanvas;
    return source.canvas;
  }

  function drawScanPhotoPreview(){
    const source=state.lastScanSource;if(!source)return;
    const select=$('#scanViewMode');
    const mode=source.viewMode||'original';
    const selected=scanViewCanvas(source,mode)||source.canvas;
    const preview=$('#scanPhotoPreview'),scale=Math.min(1,1000/Math.max(selected.width,selected.height));
    preview.width=Math.max(1,Math.round(selected.width*scale));
    preview.height=Math.max(1,Math.round(selected.height*scale));
    preview.getContext('2d').drawImage(selected,0,0,preview.width,preview.height);
    for(const option of select.options){
      option.disabled=['corrected','normalized','diagnostic'].includes(option.value)&&!source.diagnostics;
    }
    select.value=mode;
    const labels={original:'Original camera photo',enhanced:'Enhanced source',corrected:'Straightened color sheet',normalized:'Shadow-normalized sheet',diagnostic:'Detected bubble positions'};
    $('#scanPhotoMeta').textContent=selected.width+' × '+selected.height+' pixels · '+labels[mode]+(source.diagnostics?' · '+source.diagnostics.engine:'');
    $('#scanDebugLegend').classList.toggle('hidden',mode!=='diagnostic');
    $('#scanPhotoArea').classList.toggle('debug-view',mode==='diagnostic'||mode==='corrected'||mode==='normalized');
    $('#scanDebugDownload').disabled=false;
    updateImageEditTools(source,mode);
    $('#scanImageZoom').value=String(source.zoom||100);
    preview.style.setProperty('--scan-zoom',String((source.zoom||100)/100));
  }

  function downloadScanView(){
    const source=state.lastScanSource;if(!source)return;
    const mode=source.viewMode||'original',canvas=scanViewCanvas(source,mode)||source.canvas;
    const save=blob=>{
      if(!blob)return;
      const url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download='GradeDock-'+mode+'-'+Date.now()+'.png';document.body.appendChild(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1500);
    };
    canvas.toBlob(save,'image/png');
  }

  function showCapturedPhoto(canvas, blob) {
    if (!canvas?.width || !canvas?.height) throw new Error('This picture is empty. Try taking another photo.');
    // Keep a separate copy: the hidden camera canvas is reused for later captures.
    const saved = document.createElement('canvas');
    saved.width = canvas.width;
    saved.height = canvas.height;
    saved.getContext('2d').drawImage(canvas, 0, 0);
    state.lastScanSource = {canvas:saved, blob, enhancedCanvas:null, viewMode:'original', diagnostics:null,selectedQuestion:null,zoom:100};
    // Apply the same image enhancement as the grader, and show what it sees.
    // This never overwrites the original image used for student-name reading.
    state.lastScanSource.enhancedCanvas=window.GradeDockScanner.enhanceForScanning(saved);
    drawScanPhotoPreview();
    $('#scanPhotoArea').classList.remove('hidden','is-success');
    $('#scanPhotoTitle').textContent = 'Photo ready for scanning';
    $('#scanIssuePanel').classList.add('hidden');
    $('#scanEmpty').classList.add('hidden');
    $('#scanResult').classList.add('hidden');
    $('#scanStatusText').textContent = 'Photo loaded. Checking the selected exam and reading the bubbles…';
    $('#scanConfidence').textContent = 'Reading…';
    $('#scanConfidence').className = 'badge neutral';
  }

  function showScanIssue(error) {
    const message=String(error?.message||error||'Unknown scanning error.');
    const keyProblem=/answer key|exam_keys|exam key|complete key/i.test(message);
    const paperProblem=/align|corner|item number|circle|marker|tilt|match|paper|sheet orientation/i.test(message);
    $('#scanIssueTitle').textContent = keyProblem ? 'The exam answer key needs attention' : paperProblem ? 'Photo received, but answers could not be detected' : 'Photo could not be scored';
    $('#scanIssueText').textContent=message;
    $('#scanIssueHint').textContent=keyProblem
      ? 'Open Exams → Set / Update Answer Key. Save an answer for every item, then retry this same photo.'
      : paperProblem
        ? 'Your GradeDock printed template is supported. The photo has already been enhanced to darken faint lines; if recognition still fails, the paper may be blurry, angled, or too low-resolution. Switch between enhanced and original views to compare.'
        : 'Check your selected section and exam, then try the same photo again. You can also select a new picture.';
    $('#scanIssuePanel').classList.remove('hidden');
    $('#editScanKeyBtn').classList.toggle('hidden',!keyProblem || !$('#scanExam').value);
    $('#retryPhotoBtn').disabled = !state.lastScanSource;
    $('#scanEmpty').classList.toggle('hidden',Boolean(state.lastScanSource));
    $('#scanResult').classList.add('hidden');
    $('#scanConfidence').textContent = 'Needs attention';
    $('#scanConfidence').className = 'badge warn';
    $('#scanStatusText').textContent = 'Picture received. ' + (keyProblem ? 'Check exam answer key.' : 'See the reason below.');
    window.GradeDockCameraView?.close?.();
    // On mobile, the recognition panel is below the camera/upload controls.
    requestAnimationFrame(()=>scanPreviewPanel()?.scrollIntoView({behavior:'smooth',block:'start'}));
  }

  async function processCanvas(canvas, blob = null, useSaved = false) {
    try {
      if (!useSaved) showCapturedPhoto(canvas, blob);
      else {
        if(state.lastScanSource){state.lastScanSource.diagnostics=null;state.lastScanSource.viewMode='original';drawScanPhotoPreview();}
        $('#scanIssuePanel').classList.add('hidden');
        $('#scanStatusText').textContent = 'Retrying this photo…';
      }
      const context = scanContext();
      if (!context.cls || !context.exam) {
        throw new Error('Select both a Section / Class and an Exam before scanning. Your photo is saved here; select them and tap Retry this photo.');
      }
      const {cls}=context, exam=await Store.examById(context.exam.id);
      if(isUnfinishedLayoutCopy(exam)) throw Error('This custom exam layout is not saved. Open Exams → Design Answer Sheet and save the layout before scanning.');
      $('#scanStatusText').textContent = `Reading ${classLabel(cls)} paper: checking answer key and bubbles…`;
      const key = requiredKey(exam,await Store.examKey(exam.id));
      if (!Array.isArray(key) || key.length !== Number(exam.question_count) || key.some(x=>!x)) {
        throw new Error('This exam does not have a complete answer key yet. Open Exams → Set / Update Answer Key and save all correct answers before scanning.');
      }
      // Give the browser one paint before the expensive synchronous OMR work.
      await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
      const printed=physicalExam(exam);
      const printedKey=Array.from({length:Number(printed.question_count)},(_,i)=>samePrintedItem(printed,exam,i+1)?key[i]||'':'');
      prepareScanEngine();
      const scanned=window.GradeDockScanner.analyze(state.lastScanSource?.canvas || canvas,printed,printedKey);
      if(state.lastScanSource){state.lastScanSource.diagnostics=scanned.diagnostics;state.lastScanSource.viewMode='diagnostic';drawScanPhotoPreview();}
      const result=mergePrintedScan(scanned,printed,exam,key);
      state.scan={...result,exam,key,classId:cls.id,className:classLabel(cls)};
      state.scanImageBlob=blob;
      renderScanResult();
      $('#scanPhotoArea').classList.add('is-success');
      $('#scanPhotoTitle').textContent = 'Scanned photo';
      $('#scanIssuePanel').classList.add('hidden');
      window.GradeDockCameraView?.close?.();
      requestAnimationFrame(()=>scanPreviewPanel()?.scrollIntoView({behavior:'smooth',block:'start'}));
      const activeScan=state.scan;
      // Name OCR is optional and must never erase a successful score.
      Promise.resolve().then(()=>window.GradeDockScanner.readStudentName(canvas,result.homography,result.orientationTransform,result.nameRegion)).then(ocr=>{
        if(state.scan!==activeScan)return;
        const input=$('#scannedStudentName'),note=$('#nameOcrStatus');
        if(!input||!note)return;
        if(ocr?.text){if(!input.value.trim())input.value=ocr.text;note.textContent=`Detected name: ${ocr.text}. Please verify before saving.`;note.className='ocr-success';}
        else if(ocr?.available===false){note.textContent='Automatic name reading is unavailable. Type the name manually.';note.className='ocr-warn';}
        else {note.textContent='I could not read the handwriting clearly. Type or correct the name manually.';note.className='ocr-warn';}
      }).catch(err=>{const note=$('#nameOcrStatus');if(note)note.textContent='Name reading unavailable. Please select the student manually.';console.warn('Optional OCR failed:',err);});
      return true;
    } catch(err) {
      state.scan=null;
      showScanIssue(err);
      console.warn('GradeDock scan could not complete:',err);
      return false;
    }
  }

  function renderScanResult() {
    const r = state.scan;
    $('#scanEmpty').classList.add('hidden');
    $('#scanResult').classList.remove('hidden');
        $('#scanConfidence').textContent = `${r.confidence}% clear responses`;
    $('#scanConfidence').className = `badge ${r.uncertain ? 'warn' : 'good'}`;
    const mirrorNote = r.cameraMirrorCorrected ? ' Camera orientation was corrected automatically.' : '';
    $('#scanStatusText').textContent = r.orientationAmbiguous
      ? 'The paper layout was detected, but orientation needs review. Verify all answers before saving.'
      : r.layoutUncertain
        ? `Row-by-row reading found ${r.alignment.alignedRows}/${r.total} clearly located rows. Check each highlighted question before saving. ${mirrorNote}`
      : r.uncertain
        ? `${r.uncertain} response${r.uncertain === 1 ? '' : 's'} need teacher confirmation before saving to ${r.className}.${mirrorNote}`
      : `All responses were read clearly. This result will be saved to ${r.className}.${mirrorNote}`;

    const grouped=n=>!!groupAt(r.exam,n), ordinaryId=a=>a.identification&&!grouped(a.question);
    const choicesForReview = number => ['', ...window.GradeDockSheet.choicesFor(r.exam,number)];
    const stateLabel = a => {
      if(a.manualOnly&&a.state!=='ok')return 'Manual checking — not on the saved sheet in this format';
      if(a.identification) return a.state !== 'ok' ? 'Unchecked — read the handwriting and choose Correct or Incorrect.' : (a.isCorrect ? '✓ Correct — teacher checked' : '✕ Incorrect — teacher checked');
      if (a.state === 'multiple') return 'Multiple marks — choose one';
      if (a.state === 'blank') return 'No clear mark — confirm blank or choose';
      if (a.state === 'low') return `Item ${a.question}: ${a.answer ? 'Possible '+a.answer : 'Unreadable'} — verify on paper`;
      return a.answer ? (a.isCorrect ? '✓ Correct' : `✕ Key: ${a.key}`) : 'Blank';
    };

    $('#scanResult').innerHTML = `
      <div class="scan-section-pill">SECTION: <strong>${esc(r.className)}</strong></div>
      <div class="score-hero"><div><small>SCORE</small><strong id="liveScore">${r.correct}/${r.total}</strong><span id="livePct">${r.percentage}%</span></div><div class="score-ring">${r.percentage}%</div></div>
      <div class="review-help"><strong>${r.orientationAmbiguous ? 'Review all answers: page direction not certain' : r.layoutUncertain ? 'Row-by-row recognition: check highlighted letters' : 'Review highlighted items.'}</strong><span>Verify uncertain bubble answers. For Identification, read the cropped handwriting and tap Correct or Incorrect. Typing is optional. GradeDock saves only after all items are checked.</span><div class="review-bulk-actions"><span id="reviewPendingCount">${r.uncertain} item${r.uncertain === 1 ? '' : 's'} to confirm</span><button type="button" id="confirmAllReviewBtn" class="btn btn-soft" ${r.answers.some(a=>!a.identification&&a.state!=='ok') && !r.requiresIndividualReview ? '' : 'disabled'} title="Bulk confirmation is disabled if the printed row positions are uncertain">✓ Confirm bubbles</button></div></div>
      <div class="answer-review">${r.answers.filter(a=>!a.identification).map(a => {
        const needsConfirm = a.state !== 'ok';
        const options = (a.manualOnly&&needsConfirm?'<option value="__pending" selected disabled>Choose answer</option>':'')+choicesForReview(a.question).map(x => `<option value="${x}" ${!a.manualOnly&&x === a.answer ? 'selected' : ''}>${x || 'Blank'}</option>`).join('');
        return `<div class="answer-chip ${a.identification ? 'identification-chip' : ''} ${needsConfirm ? 'uncertain needs-confirm' : a.isCorrect ? 'correct' : 'wrong'}" data-answer-chip="${a.question}">
          <b>${a.question}${a.manualOnly?' · Manual':''}</b>
          <select data-review="${a.question}" aria-label="Answer for item ${a.question}">${options}</select>
          <small data-review-status="${a.question}">${stateLabel(a)}</small>
          ${needsConfirm ? `<button type="button" class="confirm-answer-btn" data-confirm-review="${a.question}">✓ Confirm</button>` : ''}
        </div>`;
      }).join('')}
      </div>
      ${r.answers.some(ordinaryId) ? `<section class="gd-id-review" aria-label="Identification review"><header><div><h3>Identification checking</h3><p>Read each actual handwritten answer. No typing required.</p></div><span id="idReviewCount" aria-live="polite"></span></header><div class="gd-id-progress" role="progressbar" aria-label="Identification progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i id="idReviewProgress"></i></div><div class="gd-id-toolbar"><button type="button" id="idUncheckedToggle" class="btn btn-soft" aria-pressed="false">Show unchecked only</button></div><div class="gd-id-list">${r.answers.filter(ordinaryId).map(a=>`<article class="gd-id-card" data-answer-chip="${a.question}"><div class="gd-id-head"><strong>Item ${a.question}</strong><span data-review-status="${a.question}">${stateLabel(a)}</span></div>${a.crop?`<button type="button" class="gd-id-image" data-zoom-id="${a.question}" aria-label="Enlarge handwritten answer for item ${a.question}"><img src="${esc(a.crop)}" alt="Handwritten answer for item ${a.question}"><span>Tap to enlarge</span></button>`:'<div class="gd-id-noimage">Crop unavailable. Verify the original paper, or retake the photo.</div>'}<div class="gd-id-key"><span>Answer key</span><strong>${esc(a.key)}</strong></div><details><summary>Optional answer transcription</summary><input type="text" maxlength="500" data-id-text="${a.question}" aria-label="Optional transcription for item ${a.question}" placeholder="Type what the student wrote (optional)" value="${esc(a.answer)}"></details><div class="gd-id-buttons"><button type="button" data-id-grade="${a.question}" data-grade="correct" aria-pressed="false">✓ Correct</button><button type="button" data-id-grade="${a.question}" data-grade="incorrect" aria-pressed="false">✕ Incorrect</button></div></article>`).join('')}</div></section>` : ''}
      ${groupsOf(r.exam).length?`<section class="gd-id-review"><header><div><h3>Problem solving / essay</h3><p>Award one score for each written question.</p></div></header><div class="gd-id-list">${groupScoreControls(r.exam,r.answers)}</div></section>`:''}
      <div class="save-scan"><div class="scanned-name-wrap"><label class="gd-name-label" for="scannedStudentName">Student name — search or select</label><input id="scannedStudentName" type="search" autocomplete="off" placeholder="Search student name…"><select id="gdScanRosterSelect" aria-label="Select student from roster"><option value="">Choose from class roster…</option></select><small id="nameOcrStatus">Reading the handwritten name…</small></div><div class="scan-save-actions"><button id="retryScanBtn" type="button" class="btn btn-soft">↻ Retry scan</button><button id="saveScanBtn" class="btn btn-primary" ${r.uncertain ? 'disabled' : ''}>Save to ${esc(r.className)}</button></div></div>`;

    const roster = state.students.filter(s => s.class_id === r.classId).sort((a,b)=>a.full_name.localeCompare(b.full_name));
    const nameInput = $('#scannedStudentName'), nameSelect = $('#gdScanRosterSelect');
    const renderNames = (q='') => {
      const matches = roster.filter(s => s.full_name.toLowerCase().includes(q.toLowerCase()));
      nameSelect.innerHTML = '<option value="">Choose from class roster…</option>' + matches.map(st => `<option value="${esc(st.full_name)}">${esc(st.full_name)}</option>`).join('');
    };
    renderNames();
    nameInput.addEventListener('input', () => renderNames(nameInput.value));
    nameSelect.addEventListener('change', () => {if(nameSelect.value) {nameInput.value=nameSelect.value;renderNames();nameSelect.value=nameInput.value;}});

    const updateChip = a => {
      const chip = $(`[data-answer-chip="${a.question}"]`);
      if (!chip) return;
      chip.classList.remove('uncertain', 'needs-confirm', 'correct', 'wrong');
      const status = chip.querySelector(`[data-review-status="${a.question}"]`);
      const confirm = chip.querySelector(`[data-confirm-review="${a.question}"]`);
      if (a.state !== 'ok') {
        chip.classList.add('uncertain', 'needs-confirm');
        if (status) status.textContent = stateLabel(a);
        if (confirm) confirm.classList.remove('hidden');
      } else {
        chip.classList.add(a.isCorrect ? 'correct' : 'wrong');
        if (status) status.textContent = a.identification ? stateLabel(a) : (a.answer ? (a.isCorrect ? '✓ Correct' : `✕ Key: ${a.key}`) : 'Blank confirmed');
        if (confirm) confirm.remove();
      }
    };

    const idRows = r.answers.filter(ordinaryId);
    $$('[data-group-score]').forEach(el=>el.onchange=()=>{const g=groupsOf(r.exam).find(x=>x.start===Number(el.dataset.groupScore));if(g&&el.value!==''){awardGroup(r.answers,g,Number(el.value));recalcScan();}});
    let onlyUnchecked = false;
    const updateIdReview = () => {
      if(!idRows.length) return;
      const checked=idRows.filter(a=>a.state==='ok').length, correct=idRows.filter(a=>a.state==='ok'&&a.isCorrect).length;
      $('#idReviewCount').textContent = `${checked}/${idRows.length} checked · ${correct} correct`;
      const percent=Math.round(checked/idRows.length*100);
      $('#idReviewProgress').style.width=percent+'%';
      $('.gd-id-progress').setAttribute('aria-valuenow',String(percent));
      for(const a of idRows){
        const card=$(`[data-answer-chip="${a.question}"]`);
        card.classList.toggle('hidden',onlyUnchecked&&a.state==='ok');
        card.classList.toggle('id-correct',a.state==='ok'&&a.isCorrect);
        card.classList.toggle('id-incorrect',a.state==='ok'&&!a.isCorrect);
        card.querySelector('[data-grade="correct"]').setAttribute('aria-pressed',String(a.state==='ok'&&a.isCorrect));
        card.querySelector('[data-grade="incorrect"]').setAttribute('aria-pressed',String(a.state==='ok'&&!a.isCorrect));
        card.querySelector('[data-review-status]').textContent=stateLabel(a);
      }
    };
    const setManualGrade=(question,correct)=>{
      if(state.scan!==r)return;
      const a=idRows.find(x=>x.question===question);if(!a)return;
      a.isCorrect=Boolean(correct);a.state='ok';a.manualGrade=true;
      updateIdReview();recalcScan();
    };
    $$('[data-id-grade]').forEach(btn=>btn.onclick=()=>setManualGrade(Number(btn.dataset.idGrade),btn.dataset.grade==='correct'));
    $$('[data-id-text]').forEach(input=>input.oninput=()=>{const a=idRows.find(x=>x.question===Number(input.dataset.idText));if(a)a.answer=input.value;});
    const filterBtn=$('#idUncheckedToggle');
    if(filterBtn)filterBtn.onclick=()=>{onlyUnchecked=!onlyUnchecked;filterBtn.setAttribute('aria-pressed',String(onlyUnchecked));filterBtn.textContent=onlyUnchecked?'Show all answers':'Show unchecked only';updateIdReview();};
    $$('[data-zoom-id]').forEach(btn=>btn.onclick=()=>{const a=idRows.find(x=>x.question===Number(btn.dataset.zoomId));if(a?.crop)openHandwritingZoom(a.crop,a.question,a.key,correct=>setManualGrade(a.question,correct));});
    updateIdReview();
    $$('[data-review]').forEach(sel => sel.addEventListener('input',()=>{sel.dataset.teacherEdited='1';}));
    $$('[data-review]').forEach(sel => sel.onchange = () => {
      const a = r.answers.find(x => x.question == sel.dataset.review);
      if (!a) return;
      a.answer = sel.value;a.teacherEdited=true;
      // A highlighted item stays unresolved until the teacher explicitly confirms it.
      if (a.state === 'ok') {
        a.isCorrect = window.GradeDockSheet.matchesAnswer(a.answer,a.key,a.identification);
        updateChip(a);
        recalcScan();
      } else {
        a.isCorrect = false;
        const status = $(`[data-review-status="${a.question}"]`);
        if (status) status.textContent = a.answer ? `Selected ${a.answer} — press ✓ Confirm` : 'Selected Blank — press ✓ Confirm';
        if(state.lastScanSource?.viewMode==='diagnostic')drawScanPhotoPreview();
      }
    });

    $$('[data-confirm-review]').forEach(btn => btn.onclick = () => {
      const a = r.answers.find(x => x.question == btn.dataset.confirmReview);
      if (!a) return;
      const sel = $(`[data-review="${a.question}"]`);
      if(a.manualOnly&&sel?.value==='__pending'){toast('Select the student answer or Blank first.','warn');return;}
      a.answer = sel ? sel.value : a.answer;
      a.state = 'ok';
      a.isCorrect = window.GradeDockSheet.matchesAnswer(a.answer,a.key,a.identification);
      updateChip(a);
      recalcScan();
      const next = r.answers.find(x => x.state !== 'ok');
      if (next) {
        const nextChip = $(`[data-answer-chip="${next.question}"]`);
        nextChip?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });

    $('#confirmAllReviewBtn').onclick = () => {
      if(r.requiresIndividualReview) return;
      const remaining = r.answers.filter(a => !a.identification && a.state !== 'ok');
      if (!remaining.length) return;
      modal(`<div class="confirm-all-dialog"><h3>Confirm all ${remaining.length} items?</h3
        <p>This will accept the currently selected answer (including Blank) for every highlighted item. Please check uncertain, multiple-mark, and blank items against the paper first. This does not save the result yet.</p>
        <div class="modal-actions"><button type="button" class="btn btn-soft" data-close-modal>Review again</button><button type="button" class="btn btn-primary" id="applyConfirmAllBtn">✓ Confirm ${remaining.length} items</button></div></div>`);
      $('#applyConfirmAllBtn').onclick = () => {
        remaining.forEach(a => {
          const sel = $(`[data-review="${a.question}"]`);
          a.answer = sel ? sel.value : a.answer;
          a.state = 'ok';
          a.isCorrect = window.GradeDockSheet.matchesAnswer(a.answer,a.key,a.identification);
          updateChip(a);
        });
        recalcScan();
        closeModal();
        toast(`${remaining.length} items confirmed. Check the score, then save.`);
      };
    };

    $('#retryScanBtn').onclick = retryScan;
    $('#saveScanBtn').onclick = saveScan;
    if(state.lastScanSource?.diagnostics)drawScanPhotoPreview();
  }

  function openHandwritingZoom(crop,question,key,onGrade){
    if(!/^data:image\/(png|jpeg|webp);base64,/.test(String(crop||'')))return;
    modal(`<div class="modal-head"><div><h3>Item ${Number(question)} — Handwriting</h3><p>Read the student's actual answer.</p></div><button class="icon-btn" data-close-modal aria-label="Close">✕</button></div><div class="gd-id-zoom-body"><div class="gd-id-zoom-scroll"><img src="${esc(crop)}" alt="Enlarged handwritten response"></div><div class="gd-id-key"><span>Answer key</span><strong>${esc(key)}</strong></div><div class="gd-id-buttons"><button type="button" id="zoomCorrect" data-grade="correct">✓ Correct</button><button type="button" id="zoomIncorrect" data-grade="incorrect">✕ Incorrect</button></div></div>`);
    $('#zoomCorrect').onclick=()=>{onGrade(true);closeModal();};
    $('#zoomIncorrect').onclick=()=>{onGrade(false);closeModal();};
  }

  function retryScan() {
    state.scan = null;
    state.scanImageBlob = null;
    state.lastScanSource = null;
    $('#scanPhotoArea').classList.add('hidden');
    $('#scanIssuePanel').classList.add('hidden');
    $('#scanResult').classList.add('hidden');
    $('#scanResult').innerHTML = '';
    $('#scanEmpty').classList.remove('hidden');
    $('#scanConfidence').textContent = 'Waiting';
    $('#scanConfidence').className = 'badge neutral';
    $('#scanStatusText').textContent = 'Ready to retry. Position the answer sheet and scan again.';
    if (window.GradeDockScanner?.stream) {
      startCameraAssist();
      const stage = $('.camera-stage');
      stage?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if ($('#cameraMode')?.classList.contains('active')) {
      $('#startCameraBtn')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function recalcScan() {
    const r = state.scan;
    r.correct = r.answers.filter(a => a.isCorrect).length;
    r.uncertain = r.answers.filter(a => a.state !== 'ok').length;
    r.percentage = Math.round(r.correct / r.total * 10000) / 100;
    r.confidence = Math.round((r.total-r.uncertain)/r.total*100);
    if(state.lastScanSource?.viewMode==='diagnostic')drawScanPhotoPreview();
    $('#liveScore').textContent = `${r.correct}/${r.total}`;
    $('#livePct').textContent = `${r.percentage}%`;
    const ring = $('.score-ring');
    if (ring) ring.textContent = `${r.percentage}%`;
    const count = $('#reviewPendingCount');
    if (count) count.textContent = `${r.uncertain} item${r.uncertain === 1 ? '' : 's'} to confirm`;
    const bulkBtn = $('#confirmAllReviewBtn');
    if (bulkBtn) bulkBtn.disabled = !r.answers.some(a=>!a.identification&&a.state!=='ok') || r.requiresIndividualReview;
    const saveBtn = $('#saveScanBtn');
    if (saveBtn) saveBtn.disabled = r.uncertain > 0;
    const badge = $('#scanConfidence');
    if (badge) {
      badge.textContent = r.uncertain ? `${r.uncertain} to confirm` : 'Checked';
      badge.className = `badge ${r.uncertain ? 'warn' : 'good'}`;
    }
    if (r.uncertain) {
      $('#scanStatusText').textContent = `${r.uncertain} highlighted response${r.uncertain === 1 ? '' : 's'} still need teacher confirmation.`;
    } else {
      $('#scanStatusText').textContent = `All highlighted responses have been checked. Ready to save to ${r.className}.`;
    }
  }

  async function saveScan() {
    const r = state.scan;
    if (!r) return;
    const unresolved = r.answers.filter(a => a.state !== 'ok');
    if (unresolved.length) {
      toast(`Confirm ${unresolved.length} highlighted answer${unresolved.length === 1 ? '' : 's'} before saving.`, 'warn');
      const first = $(`[data-answer-chip=\"${unresolved[0].question}\"]`);
      first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const name = $('#scannedStudentName').value.trim();
    if (!name) {
      toast('Type the student name shown on the answer sheet.', 'warn');
      $('#scannedStudentName').focus();
      return;
    }

    const payload = {
      exam_id: r.exam.id,
      class_id: r.classId,
      student_name: name,
      score: r.correct,
      total_items: r.total,
      percentage: r.percentage,
      review_count: r.uncertain
    };

    try {
      processModal('Saving scan…', `Recording ${name}'s result in ${r.className}.`, '⌗');
      await Store.saveResult(payload, r.answers, null);
      state.scan = null;
      state.scanImageBlob = null;
      state.lastScanSource = null;
      $('#scanPhotoArea').classList.add('hidden');
      $('#scanIssuePanel').classList.add('hidden');
      $('#scanResult').classList.add('hidden');
      $('#scanEmpty').classList.remove('hidden');
      $('#scanStatusText').textContent = `Saved to ${r.className}. Ready for the next paper.`;
      await refresh();
      successModal('Scan complete', `${name}'s paper was scanned and saved successfully.`, `${r.correct}/${r.total} • ${r.percentage}% • ${r.className}`, 'Scan next paper', () => {
        go('scan');
        $('#scanStatusText').textContent = `Ready for the next ${r.className} paper.`;
        if (window.GradeDockScanner?.stream) startCameraAssist();
      });
    } catch (err) { closeModal(); toast(err.message, 'warn'); }
  }

  const Analysis = window.GradeDockItemAnalysis;

  async function buildItemAnalysisReport() {
    const examId = $('#itemAnalysisExam')?.value || '';
    const classId = $('#itemAnalysisClass')?.value || '';
    if (!examId) throw new Error('Choose an exam first.');
    const exam = state.exams.find(e => e.id === examId);
    if (!exam) throw new Error('Exam not found.');

    const selectedResults = state.results.filter(r => r.exam_id === examId && (!classId || r.class_id === classId));
    if (!selectedResults.length) throw new Error('There are no saved scan results for this exam and section yet.');

    const detailed = await Promise.all(selectedResults.map(async result => {
      try { return { result, answers: await Store.resultAnswers(result.id) }; }
      catch (_) { return { result, answers: [] }; }
    }));
    const usable = detailed.filter(x => x.answers.length);
    if (!usable.length) throw new Error('These results do not contain saved per-item answers yet, so item analysis cannot be generated.');

    const key = await Store.examKey(examId);
    const choiceCount = Number(exam.choice_count || 4);
    const choices = [...new Set(Array.from({length:Number(exam.question_count)},(_,i)=>window.GradeDockSheet.choicesFor(exam,i+1)).flat())].sort((a,b)=>['A','B','C','D','E','T','F'].indexOf(a)-['A','B','C','D','E','T','F'].indexOf(b));
    const questionCount = Number(exam.question_count || key.length || 0);
    const sorted = [...usable].sort((a, b) => Number(b.result.score || 0) - Number(a.result.score || 0) || String(a.result.student_name || '').localeCompare(String(b.result.student_name || '')) || String(a.result.id || '').localeCompare(String(b.result.id || '')));
    const groupSize = Analysis.groupSize(sorted.length);
    const upper = groupSize ? sorted.slice(0, groupSize) : [];
    const lower = groupSize ? sorted.slice(-groupSize) : [];

    const answerAt = (entry, item) => entry.answers.find(a => Number(a.question_number) === item);
    const rows = Array.from({ length: questionCount }, (_, idx) => idx+1).filter(item=>!groupAt(exam,item)).map(item=>{const idx=item-1;
      const answerRows = usable.map(entry => answerAt(entry, item)).filter(Boolean);
      const n = answerRows.length;
      const correct = answerRows.filter(a => Boolean(a.is_correct)).length;
      const blank = answerRows.filter(a => !a.is_correct && (window.GradeDockSheet.isIdentification(exam,item) ? a.status==='blank' : !String(a.student_answer || '').trim())).length;
      const incorrect = Math.max(0, n - correct - blank);
      const percentCorrect = n ? Math.round(correct / n * 10000) / 100 : 0;
      const distribution = Object.fromEntries(choices.map(choice => [choice, window.GradeDockSheet.isIdentification(exam,item) ? 0 : answerRows.filter(a => a.student_answer === choice).length]));
      const upperCorrect = upper.filter(entry => Boolean(answerAt(entry, item)?.is_correct)).length;
      const lowerCorrect = lower.filter(entry => Boolean(answerAt(entry, item)?.is_correct)).length;
      const metrics = Analysis.metrics(upperCorrect, lowerCorrect, groupSize);
      const correctAnswer = key[idx] || answerRows.find(Boolean)?.correct_answer || '';
      return {
        item, correctAnswer, examinees: n, correct, incorrect, blank, percentCorrect,
        upperCorrect, lowerCorrect, ...metrics, distribution
      };
    });

    const classInfo = classId ? state.classes.find(c => c.id === classId) : null;
    const analyzedResults = usable.map(x => x.result);
    const meanScore = analyzedResults.length ? analyzedResults.reduce((sum, r) => sum + Number(r.score || 0), 0) / analyzedResults.length : 0;
    const mps = questionCount ? (meanScore / questionCount) * 100 : 0;
    // GradeDock follows the common DepEd consolidated-report convention where
    // Minimum Proficiency Level (MPL) is 60% of the total test items.
    const mpl = Math.ceil(questionCount * 0.60);
    const learnersAtOrAboveMpl = analyzedResults.filter(r => Number(r.score || 0) >= mpl).length;
    const percentAtOrAboveMpl = analyzedResults.length ? learnersAtOrAboveMpl / analyzedResults.length * 100 : 0;
    const avg = Math.round(mps * 100) / 100;
    const ranked = rows.filter(r => r.examinees).sort((a, b) => a.percentCorrect - b.percentCorrect);
    return {
      exam,
      classInfo,
      sectionLabel: classInfo ? `Grade ${classInfo.grade_level || '—'} • ${classLabel(classInfo)}` : 'All sections',
      examinees: usable.length,
      groupSize,
      upperGroup: upper.map(x => x.result),
      lowerGroup: lower.map(x => x.result),
      actionCounts: {RETAIN:rows.filter(x=>x.action==='RETAIN').length,REVISE:rows.filter(x=>x.action==='REVISE').length,REMOVE:rows.filter(x=>x.action==='REMOVE').length},
      meanScore: Math.round(meanScore * 100) / 100,
      mps: Math.round(mps * 100) / 100,
      mpl,
      mplPercent: 60,
      learnersAtOrAboveMpl,
      percentAtOrAboveMpl: Math.round(percentAtOrAboveMpl * 100) / 100,
      averagePercentage: avg,
      easiest: ranked.length ? ranked[ranked.length - 1] : null,
      mostDifficult: ranked.length ? ranked[0] : null,
      rows,
      choices
    };
  }

  function itemAnalysisRowClass(row) {
    if (row.difficulty === 'Difficult') return 'analysis-difficult';
    if (row.difficulty === 'Easy') return 'analysis-easy';
    return 'analysis-moderate';
  }

  async function previewItemAnalysis() {
    const button = $('#previewItemAnalysisBtn');
    if (button) { button.disabled = true; button.textContent = 'Building preview…'; }
    try {
      const report = await buildItemAnalysisReport();
      const rows = report.rows.map(row => `<tr class="${itemAnalysisRowClass(row)}">
        <td><b>${row.item}</b></td><td>${esc(row.correctAnswer || '—')}</td>
        <td>${row.upperCorrect}</td><td>${row.du == null ? '—' : row.du.toFixed(2)}</td>
        <td>${row.lowerCorrect}</td><td>${row.dl == null ? '—' : row.dl.toFixed(2)}</td>
        <td><b>${row.difficultyIndex == null ? '—' : row.difficultyIndex.toFixed(2)}</b></td>
        <td><span class="difficulty-pill ${row.difficulty === 'Moderately Difficult' ? 'moderate' : row.difficulty.toLowerCase().replace(/\s/g,'-')}">${esc(row.difficulty)}</span></td>
        <td>${row.discrimination == null ? '—' : row.discrimination.toFixed(2)}</td><td>${esc(row.discriminationInterpretation)}</td>
        <td><span class="gd-action-pill ${row.action.toLowerCase().replace(/\s/g,'-')}">${esc(row.action)}</span></td>
        <td>${row.percentCorrect.toFixed(2)}%</td>
      </tr>`).join('');
      modal(`
        <div class="modal-head"><div><span class="kicker">ITEM ANALYSIS PREVIEW</span><h3>${esc(report.exam.title)}</h3><p>${esc(report.sectionLabel)} • ${report.examinees} analyzed result${report.examinees === 1 ? '' : 's'}</p></div><button class="icon-btn" data-close-modal>✕</button></div>
        <div class="analysis-summary-grid">
          <div><small>EXAMINEES</small><strong>${report.examinees}</strong></div>
          <div><small>UPPER / LOWER 25%</small><strong>${report.groupSize} each</strong></div>
          <div><small>MPS</small><strong>${report.mps}%</strong></div>
          <div><small>RETAIN</small><strong>${report.actionCounts.RETAIN}</strong></div>
          <div><small>REVISE</small><strong>${report.actionCounts.REVISE}</strong></div>
          <div><small>REMOVE</small><strong>${report.actionCounts.REMOVE}</strong></div>
        </div>
        <div class="analysis-guide"><b>MA Math Ed 215 method:</b> Rank students by total score and take the upper and lower 25% (whole number of students per group). DU = upper correct ÷ upper group, DL = lower correct ÷ lower group, difficulty index = (upper correct + lower correct) ÷ (2 × group size), and discrimination index = DU − DL. Indices are shown to two decimal places. Difficulty: Difficult 0.00–0.40, Moderately Difficult 0.41–0.60, Easy 0.61–1.00. Discrimination: Not Discriminating ≤0.19, Moderately Discriminating 0.20–0.29, Discriminating ≥0.30. Recommendations follow the PPT's conditions. <b>All % Correct</b> separately uses every saved answer. ${!report.groupSize ? '<b>At least four complete scans are required for upper/lower group analysis.</b>' : ''}</div>
        <div class="analysis-table-wrap"><table class="analysis-table"><thead><tr><th>Item</th><th>Key</th><th>Upper Correct</th><th>DU</th><th>Lower Correct</th><th>DL</th><th>Difficulty Index</th><th>Difficulty</th><th>Discrimination Index</th><th>Discrimination</th><th>Action</th><th>All % Correct</th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="modal-actions analysis-actions"><button type="button" class="btn btn-soft" data-close-modal>Close</button><button type="button" id="downloadItemAnalysisExcelBtn" class="btn btn-primary">⇩ Download Excel</button></div>`);
      $('#downloadItemAnalysisExcelBtn').onclick = async () => {
        const btn = $('#downloadItemAnalysisExcelBtn');
        btn.disabled = true; btn.textContent = 'Preparing Excel…';
        try { await downloadItemAnalysisExcel(report); toast('Item analysis Excel downloaded'); }
        catch (err) { toast(err.message, 'warn'); }
        finally { btn.disabled = false; btn.textContent = '⇩ Download Excel'; }
      };
    } catch (err) {
      toast(Store.friendlyError ? Store.friendlyError(err) : err.message, 'warn');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'Preview item analysis'; }
    }
  }

  async function downloadItemAnalysisExcel(report) {
    if (!window.ExcelJS) throw new Error('Excel export library is not available. Reload GradeDock while online, then try again.');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'GradeDock';
    workbook.created = new Date();
    workbook.calcProperties.fullCalcOnLoad = true;
    const NAVY='FF172B4D', BLUE='FF2563EB', LIGHT='FFEFF6FF', BORDER='FFD6DEE9', WHITE='FFFFFFFF';
    const border = {top:{style:'thin',color:{argb:BORDER}},bottom:{style:'thin',color:{argb:BORDER}},left:{style:'thin',color:{argb:BORDER}},right:{style:'thin',color:{argb:BORDER}}};
    const titleBar = (ws, lastColumn, title, subtitle) => {
      ws.mergeCells(1,1,1,lastColumn);
      const cell=ws.getCell(1,1);cell.value=title;cell.font={bold:true,size:17,color:{argb:WHITE}};
      cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:NAVY}};
      cell.alignment={vertical:'middle',horizontal:'center'};ws.getRow(1).height=34;
      ws.mergeCells(2,1,2,lastColumn);const c=ws.getCell(2,1);c.value=subtitle;c.font={color:{argb:'FF475569'},italic:true};c.alignment={horizontal:'center'};ws.getRow(2).height=24;
    };
    const styleHeader = row => {row.height=34;row.eachCell(c=>{c.font={bold:true,color:{argb:WHITE}};c.fill={type:'pattern',pattern:'solid',fgColor:{argb:BLUE}};c.alignment={horizontal:'center',vertical:'middle',wrapText:true};c.border=border;});};
    const styleBody = (row,i) => {row.height=24;row.eachCell({includeEmpty:true},c=>{c.border=border;c.alignment={vertical:'middle',horizontal:'center',wrapText:true};if(i%2)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8FAFC'}};});};

    const summary=workbook.addWorksheet('Summary',{views:[{state:'frozen',ySplit:3}]});
    summary.getColumn(1).width=38;summary.getColumn(2).width=33;
    titleBar(summary,2,'GradeDock | MA Item Analysis',`${report.exam.title} • ${report.sectionLabel}`);
    const items=[
      ['Exam',report.exam.title],['Section',report.sectionLabel],
      ['Analyzed Papers',report.examinees],['Upper 25% Group (count)',report.groupSize],
      ['Lower 25% Group (count)',report.groupSize],['Total possible points',Number(report.exam.question_count)],['Items included in item analysis',report.rows.length],
      ['Mean Score',report.meanScore],['MPS — all papers',report.mps/100],
      ['MPL — 60% of total items',report.mpl],['Learners at / above MPL',report.learnersAtOrAboveMpl],
      ['% at / above MPL',report.percentAtOrAboveMpl/100],
      ['Items to RETAIN',report.actionCounts.RETAIN],['Items to REVISE',report.actionCounts.REVISE],
      ['Items to REMOVE',report.actionCounts.REMOVE],
      ['Generated',new Date()]
    ];
    items.forEach((r,i)=>{const row=summary.getRow(i+4);row.values=r;row.height=23;styleBody(row,i);row.getCell(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:LIGHT}};row.getCell(1).font={bold:true,color:{argb:NAVY}};row.getCell(2).alignment={vertical:'middle',horizontal:'left',wrapText:true};});
    summary.getCell('B10').numFmt='0.00';summary.getCell('B11').numFmt='0.00%';summary.getCell('B14').numFmt='0.00%';summary.getCell('B18').numFmt='mmm d, yyyy h:mm AM/PM';

    const ws=workbook.addWorksheet('Item Analysis',{views:[{state:'frozen',ySplit:7,xSplit:2}]});
    const headers=['Item','Key','Upper Correct','DU','Lower Correct','DL','Difficulty Index (DI)','Difficulty','Discrimination Index (ID)','Discrimination','Action','All Correct','All Responses','All % Correct','Blank','Incorrect',...report.choices.map(x=>`${x} Count`)];
    titleBar(ws,headers.length,'GradeDock | Item Analysis — Upper & Lower 25%',`${report.exam.title} • ${report.sectionLabel} • ${report.examinees} papers`);
    ws.mergeCells(3,1,3,headers.length);
    ws.getCell(3,1).value='Source: MA Math Ed 215, Item Analysis (slides 7–13). DU=upper correct / group; DL=lower correct / group; DI=(upper correct + lower correct)/(2×group size); ID=DU−DL.';
    ws.getCell(3,1).font={size:10,italic:true,color:{argb:'FF475569'}};ws.getCell(3,1).alignment={wrapText:true,horizontal:'center'};ws.getRow(3).height=27;
    ws.mergeCells('A4:C4');ws.getCell('A4').value='Upper/Lower group size (each):';ws.getCell('A4').font={bold:true,color:{argb:NAVY}};
    ws.getCell('D4').value=report.groupSize;ws.getCell('D4').font={bold:true,color:{argb:'FF1D4ED8'}};ws.getCell('D4').fill={type:'pattern',pattern:'solid',fgColor:{argb:LIGHT}};ws.getCell('D4').alignment={horizontal:'center'};
    ws.mergeCells(4,5,4,headers.length);ws.getCell(4,5).value='The full-sample % Correct is additional information; DI and ID use only the upper and lower 25% groups as on the sample PPT sheet.';ws.getCell(4,5).font={italic:true,size:10,color:{argb:'FF64748B'}};ws.getCell(4,5).alignment={wrapText:true,vertical:'middle'};ws.getRow(4).height=30;
    ws.mergeCells(5,1,5,headers.length);ws.getCell(5,1).value='DI 0.00–0.40 Difficult | 0.41–0.60 Moderately Difficult | 0.61–1.00 Easy     •     ID ≤0.19 Not Discriminating | 0.20–0.29 Moderately Discriminating | ≥0.30 Discriminating';ws.getCell(5,1).alignment={wrapText:true,horizontal:'center'};ws.getCell(5,1).font={size:10,color:{argb:NAVY}};ws.getRow(5).height=30;
    ws.mergeCells(6,1,6,headers.length);ws.getCell(6,1).value='Action: ID ≥0.30 → RETAIN; ID 0.20–0.29 → REVISE; ID ≤0.19 → REVISE if moderately difficult, otherwise REMOVE.';ws.getCell(6,1).alignment={wrapText:true,horizontal:'center'};ws.getCell(6,1).font={size:10,bold:true,color:{argb:'FF334155'}};ws.getRow(6).height=28;
    const header=ws.getRow(7);header.values=headers;styleHeader(header);
    report.rows.forEach((r,index)=>{
      const ri=index+8;
      const row=ws.getRow(ri);
      row.values=[r.item,r.correctAnswer||'',r.upperCorrect,'',r.lowerCorrect,'','','','','','',r.correct,r.examinees,'',r.blank,r.incorrect,...report.choices.map(c=>r.distribution[c]||0)];
      // Excel formulas permit teachers to inspect, correct, or recompute every index.
      row.getCell(4).value={formula:`IF($D$4=0,"",ROUND(C${ri}/$D$4,2))`,result:r.du==null?'':r.du};
      row.getCell(6).value={formula:`IF($D$4=0,"",ROUND(E${ri}/$D$4,2))`,result:r.dl==null?'':r.dl};
      row.getCell(7).value={formula:`IF($D$4=0,"",ROUND((C${ri}+E${ri})/(2*$D$4),2))`,result:r.difficultyIndex==null?'':r.difficultyIndex};
      row.getCell(8).value={formula:`IF(G${ri}="","Insufficient data",IF(G${ri}<=0.4,"Difficult",IF(G${ri}<=0.6,"Moderately Difficult","Easy")))`,result:r.difficulty};
      row.getCell(9).value={formula:`IF(OR(D${ri}="",F${ri}=""),"",ROUND(D${ri}-F${ri},2))`,result:r.discrimination==null?'':r.discrimination};
      row.getCell(10).value={formula:`IF(I${ri}="","Insufficient data",IF(I${ri}<0.2,"Not Discriminating",IF(I${ri}<0.3,"Moderately Discriminating","Discriminating")))`,result:r.discriminationInterpretation};
      row.getCell(11).value={formula:`IF(OR(G${ri}="",I${ri}=""),"INSUFFICIENT DATA",IF(I${ri}>=0.3,"RETAIN",IF(AND(G${ri}>0.4,G${ri}<=0.6),"REVISE",IF(I${ri}>=0.2,"REVISE","REMOVE"))))`,result:r.action};
      row.getCell(14).value={formula:`IF(M${ri}=0,"",ROUND(L${ri}/M${ri},4))`,result:r.examinees?r.correct/r.examinees:0};
      styleBody(row,index);
      [4,6,7,9].forEach(i=>row.getCell(i).numFmt='0.00');row.getCell(14).numFmt='0.00%';
      row.getCell(2).font={bold:true,color:{argb:'FF1D4ED8'}};
      const actionColor=r.action==='RETAIN'?'FFE8F7ED':r.action==='REMOVE'?'FFFFE8E8':'FFFFF5D6';
      row.getCell(11).fill={type:'pattern',pattern:'solid',fgColor:{argb:actionColor}};
      row.getCell(11).font={bold:true,color:{argb:r.action==='RETAIN'?'FF166534':r.action==='REMOVE'?'FF991B1B':'FF92400E'}};
      if (typeof r.discrimination==='number' && r.discrimination<0) row.getCell(9).font={bold:true,color:{argb:'FF991B1B'}};
    });
    ws.autoFilter={from:{row:7,column:1},to:{row:7+report.rows.length,column:headers.length}};
    [8,9,16,10,16,10,18,23,20,27,22,12,14,14,10,12,...report.choices.map(()=>11)].forEach((w,i)=>ws.getColumn(i+1).width=w);
    ws.printOptions={horizontalCentered:true};ws.pageSetup={orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0,paperSize:9};
    ws.headerFooter.oddFooter='GradeDock | MA Math Ed 215 • Page &P / &N';

    const rules=workbook.addWorksheet('Interpretation Guide');
    [28,24,27,26].forEach((w,i)=>rules.getColumn(i+1).width=w);
    titleBar(rules,4,'MA Math Ed 215 | Formula & Decision Guide','Based on uploaded Item-Analysis.pdf, pages 7–13');
    const info=[
      ['Group selection','Rank students by test score','Upper 25% and lower 25%','Take equal whole-number groups, without overlap'],
      ['DU','Upper correct ÷ group size','Round to 2 decimals','Displayed as in the PPT table'],
      ['DL','Lower correct ÷ group size','Round to 2 decimals','Displayed as in the PPT table'],
      ['Difficulty Index','(Upper Correct + Lower Correct) ÷ (2 × group size)','Round to 2 decimals','Uses counts; matches PPT sample page 13'],
      ['Discrimination Index','DU − DL','Round to 2 decimals','Negative is Not Discriminating'],
      ['Difficult','DI 0.00–0.40','',''],
      ['Moderately Difficult','DI 0.41–0.60','',''],
      ['Easy','DI 0.61–1.00','',''],
      ['Not Discriminating','ID ≤0.19','',''],
      ['Moderately Discriminating','ID 0.20–0.29','',''],
      ['Discriminating','ID ≥0.30','',''],
      ['DIFFICULT + Not Discriminating','','','REMOVE'],
      ['DIFFICULT + Moderately Discriminating','','','REVISE'],
      ['DIFFICULT + Discriminating','','','RETAIN'],
      ['MODERATELY DIFFICULT + Not Discriminating','','','REVISE'],
      ['MODERATELY DIFFICULT + Moderately Discriminating','','','REVISE'],
      ['MODERATELY DIFFICULT + Discriminating','','','RETAIN'],
      ['EASY + Not Discriminating','','','REMOVE'],
      ['EASY + Moderately Discriminating','','','REVISE'],
      ['EASY + Discriminating','','','RETAIN'],
      ['Important distinction','Slide 7 gives the all-responses difficulty proportion.','Slide 13 calculates it from the selected upper/lower 25% groups.','GradeDock DI/ID follows the slide 13 Excel example.'],
      ['Small data','If fewer than 4 saved papers have item-level answers, groups cannot be formed.','','The action displays INSUFFICIENT DATA.'],
      ['Missing submissions','The report uses saved scans with per-question records.','','All % Correct uses recorded item responses.'],
      ['Reference','MA Math Ed 215 — Item Analysis','R. R. Briones, PhD','Slides 7–13 (user-provided PDF)']
    ];
    const hr=rules.getRow(4);hr.values=['Term / Condition','Formula / Range','Meaning','Action / Note'];styleHeader(hr);
    info.forEach((r,i)=>{const row=rules.getRow(i+5);row.values=r;row.height=(i>=20?38:27);row.eachCell({includeEmpty:true},c=>{c.border=border;c.alignment={vertical:'middle',wrapText:true};if(i%2)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF8FAFC'}};});if(/^(DIFFICULT|MODERATELY DIFFICULT|EASY) \+/.test(String(r[0])))row.getCell(4).font={bold:true,color:{argb:r[3]==='RETAIN'?'FF166534':r[3]==='REMOVE'?'FF991B1B':'FF92400E'}};});
    rules.views=[{state:'frozen',ySplit:4}];

    const groups=workbook.addWorksheet('25% Group Audit',{views:[{state:'frozen',ySplit:4}]});
    titleBar(groups,4,'Upper & Lower 25% Selection','Audit which saved papers were ranked into each group');
    [16,31,14,18].forEach((w,i)=>groups.getColumn(i+1).width=w);
    const gh=groups.getRow(4);gh.values=['Group','Student Name','Total Score','Items'];styleHeader(gh);
    const g=[...report.upperGroup.map(x=>['Upper 25%',x.student_name||'',Number(x.score||0),Number(x.total_items||report.exam.question_count)]),...report.lowerGroup.map(x=>['Lower 25%',x.student_name||'',Number(x.score||0),Number(x.total_items||report.exam.question_count)])];
    g.forEach((x,i)=>{const row=groups.addRow(x);styleBody(row,i);});
    const buffer=await workbook.xlsx.writeBuffer();
    const blob=new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');link.href=url;
    const safeTitle=String(report.exam.title||'exam').replace(/[^a-z0-9_-]+/gi,'-').replace(/^-|-$/g,'')||'exam';
    link.download=`GradeDock-Item-Analysis-MA-Method-${safeTitle}.xlsx`;
    document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1200);
  }

  async function exportResultsExcel() {
    if (!window.ExcelJS) { toast('Excel export library is not available. Reload GradeDock while online, then try again.', 'warn'); return; }
    const sections = orderedResults($('#resultClassFilter')?.value, $('#resultExamFilter')?.value);
    const ordered = sections.flatMap(section => section.groups.flatMap(({label,rows}) =>
      rows.map(result => ({result,label}))));
    const filtered = ordered.map(entry=>entry.result);
    if (!filtered.length) { toast('There are no results to export for the current filter.', 'warn'); return; }

    processModal('Preparing Excel…', 'Formatting GradeDock results with clear headers, borders, colors, and readable dates.', '⇩');
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'GradeDock'; workbook.created = new Date();
      const ws = workbook.addWorksheet('Results', { views: [{ state:'frozen', ySplit:5 }] });
      const headers = ['Section','Grade Level','Student','Exam','Score','Total','Percentage','Review','Date','Group'];
      ws.mergeCells(1,1,1,headers.length);
      const title = ws.getCell(1,1); title.value = 'GradeDock Results';
      title.font = { bold:true, size:18, color:{argb:'FFFFFFFF'} };
      title.fill = { type:'pattern', pattern:'solid', fgColor:{argb:'FF1D4ED8'} };
      title.alignment = { horizontal:'center', vertical:'middle' }; ws.getRow(1).height = 30;

      ws.mergeCells(2,1,2,headers.length);
      const filters = [];
      const classId = $('#resultClassFilter')?.value || '';
      const examId = $('#resultExamFilter')?.value || '';
      if (classId) { const c = state.classes.find(x => x.id === classId); if (c) filters.push(`Grade ${c.grade_level || '—'} • ${classLabel(c)}`); }
      if (examId) filters.push(examTitle(examId));
      ws.getCell(2,1).value = filters.length ? filters.join(' • ') : 'All saved results';
      ws.getCell(2,1).alignment = { horizontal:'center' }; ws.getCell(2,1).font = { italic:true, color:{argb:'FF64748B'} };

      const avgPct = filtered.reduce((sum,r) => sum + Number(r.percentage || 0), 0) / filtered.length;
      ws.mergeCells('A3:B3'); ws.getCell('A3').value = `Papers: ${filtered.length}`;
      ws.mergeCells('C3:D3'); ws.getCell('C3').value = `Average: ${avgPct.toFixed(2)}%`;
      ws.mergeCells('E3:F3'); ws.getCell('E3').value = `Generated: ${new Date().toLocaleDateString()}`;
      ['A3','C3','E3'].forEach(ref => { ws.getCell(ref).font={bold:true,color:{argb:'FF334155'}}; ws.getCell(ref).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFEFF6FF'}}; ws.getCell(ref).alignment={horizontal:'center'}; });

      const headerRow = ws.getRow(5); headerRow.values = headers; headerRow.height = 28;
      headerRow.eachCell(cell => {
        cell.font = { bold:true, color:{argb:'FFFFFFFF'} };
        cell.fill = { type:'pattern', pattern:'solid', fgColor:{argb:'FF2563EB'} };
        cell.alignment = { horizontal:'center', vertical:'middle', wrapText:true };
        cell.border = { top:{style:'thin',color:{argb:'FF9FB3D1'}}, left:{style:'thin',color:{argb:'FF9FB3D1'}}, bottom:{style:'thin',color:{argb:'FF9FB3D1'}}, right:{style:'thin',color:{argb:'FF9FB3D1'}} };
      });

      ordered.forEach(({result:r,label}, idx) => {
        const cls = state.classes.find(c => c.id === r.class_id);
        const row = ws.addRow([
          resultClassLabel(r), r.grade_level || cls?.grade_level || '', r.student_name || 'Unnamed student',
          examTitle(r.exam_id), Number(r.score || 0), Number(r.total_items || 0), Number(r.percentage || 0)/100,
          Number(r.review_count || 0), r.created_at ? new Date(r.created_at) : '', label
        ]);
        if (idx === 0 || ordered[idx-1].label !== label || ordered[idx-1].result.class_id !== r.class_id) {
          row.getCell(10).font = {bold:true,color:{argb:'FF1D4ED8'}};
        }
        row.height = 22;
        row.eachCell(cell => {
          cell.border = { top:{style:'thin',color:{argb:'FFD6DEE9'}}, left:{style:'thin',color:{argb:'FFD6DEE9'}}, bottom:{style:'thin',color:{argb:'FFD6DEE9'}}, right:{style:'thin',color:{argb:'FFD6DEE9'}} };
          cell.alignment = { vertical:'middle', wrapText:true };
          if (idx % 2 === 1) cell.fill = { type:'pattern', pattern:'solid', fgColor:{argb:'FFF8FAFC'} };
        });
        row.getCell(5).alignment = row.getCell(6).alignment = row.getCell(7).alignment = row.getCell(8).alignment = { horizontal:'center', vertical:'middle' };
        row.getCell(7).numFmt = '0.00%';
        row.getCell(9).numFmt = 'mmm d, yyyy h:mm AM/PM';
        const pct = Number(r.percentage || 0);
        row.getCell(7).fill = { type:'pattern', pattern:'solid', fgColor:{argb: pct >= 75 ? 'FFE8F7ED' : pct >= 60 ? 'FFFFF5D6' : 'FFFFE8E8'} };
        row.getCell(7).font = { bold:true, color:{argb: pct >= 75 ? 'FF166534' : pct >= 60 ? 'FF92400E' : 'FF991B1B'} };
        if (Number(r.review_count || 0) > 0) { row.getCell(8).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFF5D6'}}; row.getCell(8).font={bold:true,color:{argb:'FF92400E'}}; }
      });
      ws.autoFilter = { from:{row:5,column:1}, to:{row:5+filtered.length,column:headers.length} };
      [18,12,28,28,10,10,13,10,24,16].forEach((w,i)=>{ ws.getColumn(i+1).width=w; });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob); const link = document.createElement('a');
      link.href=url; link.download='GradeDock-Results.xlsx'; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1200);
      closeModal(); toast('Formatted Excel results downloaded');
    } catch (err) { closeModal(); toast(err.message, 'warn'); }
  }

  // Draw the guide in video coordinates, matching object-fit:contain exactly.
  function setCameraAssistStatus(status = {}, visible = true) {
    const box=$('#cameraEdgeGuide'),video=$('#cameraVideo'),live=$('#cameraEdgeStatus');
    const corners=['TL','TR','BL','BR'].map(id=>$('#cameraCorner'+id));
    if(!box||!video||corners.some(c=>!c))return;
    if(!visible){
      box.classList.add('hidden');
      if(live)live.textContent='';
      return;
    }
    const w=video.videoWidth||1000,h=video.videoHeight||1414;
    box.setAttribute('viewBox',`0 0 ${w} ${h}`);
    const ready=status.ready===true&&status.state==='ready'&&Array.isArray(status.outline)&&
      status.outline.length===4&&status.outline.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
    let points;
    if(ready){
      // Each square follows its own detected registration marker.
      points=status.outline.map(p=>[p.x*w,p.y*h]);
    }else{
      // Fixed alignment targets match the four printed registration squares.
      const rw=Math.min(w*.88,h*.88*1000/1414),rh=rw*1414/1000;
      const x=(w-rw)/2,y=(h-rh)/2;
      points=[[x+.052*rw,y+.0368*rh],[x+.948*rw,y+.0368*rh],
              [x+.052*rw,y+.9632*rh],[x+.948*rw,y+.9632*rh]];
    }
    const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
    const short=Math.min(distance(points[0],points[1]),distance(points[2],points[3]),
                         distance(points[0],points[2]),distance(points[1],points[3]));
    const side=Math.max(Math.min(w,h)*.027,Math.min(Math.min(w,h)*.065,short*.085));
    const clamp=(v,max)=>Math.max(0,Math.min(max,v));
    corners.forEach((corner,i)=>{
      corner.setAttribute('x',clamp(points[i][0]-side/2,w-side));
      corner.setAttribute('y',clamp(points[i][1]-side/2,h-side));
      corner.setAttribute('width',side);
      corner.setAttribute('height',side);
    });
    box.classList.toggle('is-ready',ready);
    box.classList.remove('hidden');
    const stateName=ready?'ready':'not-ready';
    if(cameraAssistLastState!==stateName){
      if(live)live.textContent=ready?'Ready to capture':'Not ready to capture';
      if(ready&&navigator.vibrate){try{navigator.vibrate(35);}catch(_){}}
    }
    cameraAssistLastState=stateName;
  }

  function stopCameraAssist(hide = true) {
    if(cameraAssistTimer) clearInterval(cameraAssistTimer);
    cameraAssistTimer=null;
    cameraAssistBusy=false;
    cameraAssistLastState='';
    if(hide) setCameraAssistStatus({},false);
  }

  function updateCameraAssist() {
    if(cameraAssistBusy || !window.GradeDockScanner?.stream) return;
    const video=$('#cameraVideo');
    if(!video) return;
    cameraAssistBusy=true;
    try {
      let status;
      try { status=window.GradeDockScanner.inspectFrame(video); }
      catch (_) { status={state:'searching',ready:false}; }
      setCameraAssistStatus(status,true);
    } finally {cameraAssistBusy=false;}
  }

  function startCameraAssist() {
    stopCameraAssist(false);
    setCameraAssistStatus({state:'starting',ready:false},true);
    updateCameraAssist();
    cameraAssistTimer=setInterval(updateCameraAssist,1000);
  }

  function switchScanMode(mode) {
    $('#cameraTab').classList.toggle('active', mode === 'camera');
    $('#uploadTab').classList.toggle('active', mode === 'upload');
    $('#cameraMode').classList.toggle('active', mode === 'camera');
    $('#uploadMode').classList.toggle('active', mode === 'upload');
    if (mode === 'upload') {
      stopCameraAssist();
      window.GradeDockScanner.stopCamera($('#cameraVideo'));
      $('#cameraPlaceholder')?.classList.remove('hidden');
      if ($('#captureBtn')) $('#captureBtn').disabled = true;
    }
  }

  function bind() {
    $$('.auth-tab').forEach(b => b.onclick = () => {
      $$('.auth-tab').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      $$('.auth-form').forEach(f => f.classList.remove('active'));
      $(`#${b.dataset.authTab}Form`).classList.add('active');
    });


    $('#signinForm').onsubmit = async e => {
      e.preventDefault();
      processModal('Signing you in…', 'Opening your GradeDock teacher workspace.');
      try {
        await Store.signin({ email: $('#signinEmail').value, password: $('#signinPassword').value });
        await enterApp();
        closeModal();
        toast('Welcome back');
      } catch (err) { closeModal(); toast(err.message, 'warn'); }
    };

    $('#signupForm').onsubmit = async e => {
      e.preventDefault();
      processModal('Creating account…', 'Setting up your GradeDock teacher workspace.');
      try {
        const d = await Store.signup({ name: $('#signupName').value, email: $('#signupEmail').value, password: $('#signupPassword').value });
        if (d.session) { await enterApp(); closeModal(); toast('Account created'); }
        else { closeModal(); successModal('Check your email', 'Your GradeDock account was created. Confirm your email before signing in.'); }
      } catch (err) { closeModal(); toast(err.message, 'warn'); }
    };

    $$('.nav-item[data-page]').forEach(b => b.onclick = () => go(b.dataset.page));
    $$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    $$('[data-action="new-exam"]').forEach(b => b.onclick = newExam);
    const quickScanBtn = $('#quickScanBtn');
    if (quickScanBtn) quickScanBtn.onclick = () => go('scan');
    $('#newClassBtn').onclick = newClass;
    $('#newExamBtn').onclick = newExam;
    $('#downloadBlankExcelBtn').onclick = async () => {
      try {
        await window.GradeDockExcel.downloadTemplate({ title: '', question_count: 40, choice_count: 4 }, [], state.user?.full_name || 'Teacher');
        toast('Dynamic Excel answer-key template downloaded');
      } catch (err) { toast(err.message, 'warn'); }
    };
    $('#classSearch').oninput = renderClasses;
    $('#examSearch').oninput = renderExams;
    $('#resultClassFilter').onchange = renderResults;
    $('#resultExamFilter').onchange = renderResults;
    $('#exportResultsBtn').onclick = exportResultsExcel;
    $('#previewItemAnalysisBtn').onclick = previewItemAnalysis;
    $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
    $('#signoutBtn').onclick = async () => {
      stopCameraAssist();
      window.GradeDockScanner.stopCamera($('#cameraVideo'));
      processModal('Signing you out…', 'Closing your GradeDock workspace safely.');
      try {
        await Store.signout();
        setTimeout(() => location.reload(), 450);
      } catch (err) { closeModal(); toast(err.message, 'warn'); }
    };

    $('#scanViewMode').onchange=()=>{
      if(!state.lastScanSource)return;
      state.lastScanSource.viewMode=$('#scanViewMode').value;drawScanPhotoPreview();
    };
    $('#scanPhotoPreview').addEventListener('click',event=>{
      const source=state.lastScanSource;if(source?.viewMode!=='diagnostic')return;
      const rows=editableDiagnosticRows(source,state.scan);if(!rows.length)return;
      const canvas=event.currentTarget,rect=canvas.getBoundingClientRect(),image=source.diagnostics.corrected;
      if(!rect.width||!rect.height)return;
      const hit=findImageBubble(rows,(event.clientX-rect.left)*image.width/rect.width,(event.clientY-rect.top)*image.height/rect.height,rect.width/image.width);
      if(hit)selectImageAnswer(hit.question,hit.choice);
    });
    $('#scanImageQuestion').onchange=()=>{const source=state.lastScanSource;if(source){source.selectedQuestion=Number($('#scanImageQuestion').value);updateImageEditTools(source,source.viewMode);}};
    $('#scanImageChoices').onclick=event=>{const button=event.target.closest('[data-image-choice]');if(button&&state.lastScanSource)selectImageAnswer(state.lastScanSource.selectedQuestion,button.dataset.imageChoice);};
    $('#scanImageZoom').oninput=event=>{const source=state.lastScanSource;if(source){source.zoom=Number(event.target.value);$('#scanPhotoPreview').style.setProperty('--scan-zoom',String(source.zoom/100));}};
    $('#scanDebugDownload').onclick=downloadScanView;
    $('#scanDebugRetry').onclick=()=>$('#retryPhotoBtn').click();
    $('#retryPhotoBtn').onclick = async () => {
      if (!state.lastScanSource) return showScanIssue(new Error('Please take or upload a photo first.'));
      const {canvas,blob}=state.lastScanSource;
      const btn=$('#retryPhotoBtn');btn.disabled=true;btn.textContent='Scanning…';
      try {await processCanvas(canvas,blob,true);}
      finally{btn.textContent='↻ Retry this photo';btn.disabled=false;}
    };
    $('#editScanKeyBtn').onclick = () => {
      const id=$('#scanExam')?.value;
      if(id)manageExamKey(id);
    };

    $('#cameraTab').onclick = () => switchScanMode('camera');
    $('#uploadTab').onclick = () => switchScanMode('upload');

    $('#startCameraBtn').onclick = async () => {
      const context = requireScanContext();
      if (!context) return;
      prepareScanEngine();
      const startBtn = $('#startCameraBtn');
      const help = $('#cameraHelpText');
      startBtn.disabled = true;
      startBtn.textContent = 'Starting…';
      $('#scanStatusText').textContent = `Opening camera for ${classLabel(context.cls)}…`;
      try {
        await window.GradeDockScanner.startCamera($('#cameraVideo'));
        $('#cameraPlaceholder').classList.add('hidden');
        $('#captureBtn').disabled = false;
        startBtn.textContent = 'Restart camera';
        if (help) help.textContent = 'Need another method? You can take a photo with your device camera instead.';
        startCameraAssist();
        $('#scanStatusText').textContent = 'Camera ready. Align the four printed marks with the red corner squares. Green means ready to capture.';
      } catch (err) {
        stopCameraAssist();
        startBtn.textContent = 'Start camera';
        $('#captureBtn').disabled = true;
        if (help) help.textContent = err.message;
        $('#scanStatusText').textContent = err.message;
        toast(err.message, 'warn');
      } finally {
        startBtn.disabled = false;
      }
    };


    $('#captureBtn').onclick = async () => {
      if (!requireScanContext()) return;
      const btn=$('#captureBtn');
      btn.disabled=true;btn.textContent='Checking paper…';
      stopCameraAssist(false);
      setCameraAssistStatus({}, false);
      try {
        const captured=await window.GradeDockScanner.captureBestFrame($('#cameraVideo'),$('#captureCanvas'));
        const ok=await processCanvas(captured.canvas,captured.blob);
        if(window.GradeDockScanner?.stream) startCameraAssist();
        else stopCameraAssist();
      } catch(err) {
        showScanIssue(err);
        if(window.GradeDockScanner?.stream)startCameraAssist();
      } finally {btn.disabled=!window.GradeDockScanner?.stream;btn.textContent='📸 Capture & check';}
    };

    $('#cameraFallbackFile').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const canvas = await window.GradeDockScanner.fileToCanvas(file, $('#captureCanvas'));
        await processCanvas(canvas, file);
      } catch (err) {
        showScanIssue(err);
      }
      e.target.value = '';
    };

    $('#scanFile').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const canvas=await window.GradeDockScanner.fileToCanvas(file,$('#captureCanvas'));
        await processCanvas(canvas,file);
      } catch(err) {showScanIssue(err);}
      e.target.value='';
    };

    $('#dropZone').ondragover = e => { e.preventDefault(); e.currentTarget.classList.add('drag'); };
    $('#dropZone').ondragleave = e => e.currentTarget.classList.remove('drag');
    $('#dropZone').ondrop = async e => {
      e.preventDefault();
      e.currentTarget.classList.remove('drag');
      const file = e.dataTransfer.files[0];
      if (!file) return;
      try {
        const canvas=await window.GradeDockScanner.fileToCanvas(file,$('#captureCanvas'));
        await processCanvas(canvas,file);
      } catch(err) {showScanIssue(err);}
    };

    $('#profileForm').onsubmit = async e => {
      e.preventDefault();
      await Store.updateProfile({ full_name: $('#profileName').value.trim(), school_name: $('#profileSchool').value.trim() });
      await refresh();
      toast('Profile updated');
    };

  }

  async function enterApp() {
    $('#authView').classList.add('hidden');
    $('#appView').classList.remove('hidden');
    await refresh();
  }

  async function init() {
    bind();
    if (Store.configured) {
      const s = await Store.session();
      if (s?.user) await enterApp();
    }
  }

  init();
})();
