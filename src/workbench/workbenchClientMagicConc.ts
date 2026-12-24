export function buildMagicAndConcurrencyScript(): string {
  return `
    // ==================== WORKSPACE 2: SPRING MAGIC ====================
    let depViewMode = 'project'; // 'project' | 'guide'
    let depCategoryFilter = 'all';
    let depSearchQuery = '';
    let focusedDepLibId = '';
    let liveCondSearchQuery = '';
    let iocBeanOrigin = 'all'; // 'all' | 'user' | 'auto'
    let iocBeanSearch = '';

    function getFilteredIocBeans() {
      if (!vizState) return [];
      const userRows = (vizState.creationOrder || []).map((b) => ({
        origin: 'user',
        order: '#' + b.step,
        typeName: b.typeName,
        beanName: b.beanName,
        source: '@' + b.stereotype,
        detail: b.dependsOn.length ? 'depends on: ' + b.dependsOn.join(', ') : '(leaf bean)',
        uri: b.uri,
        line: b.line,
        col: b.col,
      }));
      const autoRows = (vizState.autoBeans || []).map((ab) => ({
        origin: 'auto',
        order: ab.source === 'actuator-live' ? 'LIVE' : 'AUTO',
        typeName: ab.typeName,
        beanName: ab.beanName,
        fqn: ab.fqn,
        source: ab.autoConfigClass,
        detail: (ab.consumers && ab.consumers.length ? 'injected into: ' + ab.consumers.map((c) => c.enclosingClass).join(', ') : ab.description || ab.starterHint),
        uri: (ab.consumers && ab.consumers[0] ? ab.consumers[0].uri : ab.configUri) || '',
        line: (ab.consumers && ab.consumers[0] ? ab.consumers[0].line : ab.configLine) || 0,
        col: 0,
      }));
      const combined = iocBeanOrigin === 'user' ? userRows : iocBeanOrigin === 'auto' ? autoRows : [...userRows, ...autoRows];
      const q = (iocBeanSearch || '').trim().toLowerCase();
      if (!q) return combined;
      return combined.filter((r) => (r.typeName + ' ' + r.beanName + ' ' + r.source + ' ' + r.detail).toLowerCase().includes(q));
    }

    function getFilteredDepItems(depModel) {
      const sourceList = depViewMode === 'project' ? (depModel.projectDeps || []) : (depModel.catalog || []);
      const q = (depSearchQuery || '').trim().toLowerCase();
      return sourceList.filter((item) => {
        if (depCategoryFilter !== 'all' && item.category !== depCategoryFilter) return false;
        if (!q) return true;
        const hay = [
          item.name, item.nickname, item.artifactId || '', item.groupId || '',
          item.protocol || '', item.tagline || '', item.underTheHood || '',
          ...(item.gotchas || []), ...(item.commonExceptions || []), ...(item.pullsIn || []),
        ].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }

    function focusDependencyLib(libId) {
      if (!libId) return;
      focusedDepLibId = libId;
      const deps = vizState && vizState.dependencies ? vizState.dependencies : null;
      if (deps && deps.projectDeps && deps.projectDeps.some((d) => d.catalogId === libId)) {
        depViewMode = 'project';
      } else {
        depViewMode = 'guide';
      }
      depCategoryFilter = 'all';
      depSearchQuery = '';
      subView.magic = 'deps';
      selectSection('magic', false, false);
      renderMagicWorkspace();
      requestAnimationFrame(() => {
        const el = document.querySelector('[data-dep-lib-id="' + libId + '"]');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    function renderMagicWorkspace() {
      if (!vizState) return;
      const m = vizState.magic;
      const depModel = vizState.dependencies || { projectDeps: [], catalog: [], springBootVersion: '', javaVersion: '', buildTools: [] };
      const ob = vizState.outbound || { clients: [], gatewayRoutes: [], refreshScopeBeans: [], configImports: [] };
      const msg = vizState.messaging || { channels: [], hasKafkaErrorHandler: false };
      const migs = vizState.migrations || [];
      const batch = vizState.batch || { jobs: [], steps: [], components: [] };
      const gql = vizState.graphql || { operations: [], schemaTypes: [] };
      const grpc = vizState.grpc || { services: [], rpcs: [] };
      const ai = vizState.springAi || { components: [], blockingWarnings: [] };
      const testAudit = vizState.testAudit || { suites: [], contextGroups: [], estimatedContextBoots: 0, dirtiesContextCount: 0, testcontainersCount: 0, recommendations: [] };
      const af = vizState.activeFeatures || {};
      const ecoCount = batch.jobs.length + gql.operations.length + grpc.services.length + grpc.rpcs.length + ai.components.length + testAudit.suites.length;
      const msgOutCount = ob.clients.length + ob.gatewayRoutes.length + msg.channels.length;
      const dataCount = m.entities.length + (m.cacheOps ? m.cacheOps.length : 0) + migs.length;

      const showDataTab = Boolean(af.dataAndCaching || af.migrations || dataCount > 0);
      const showMessagingTab = Boolean(af.outboundClients || af.messaging);
      const showEcoTab = Boolean(af.batch || af.graphql || af.grpc || af.springAi || af.testIntelligence || af.modulith);

      const magicTabs = [
        { key: 'ioc', label: 'IoC & Annotations' },
        { key: 'deps', label: '📦 Deps (' + depModel.projectDeps.length + ')' },
        { key: 'conditions', label: 'Profiles & Conditions (' + m.conditions.length + ')' },
        { key: 'security', label: 'Security (' + m.securityRules.length + ')' },
      ];
      if (showDataTab) {
        const hasCacheOrMig = (m.cacheOps && m.cacheOps.length > 0) || migs.length > 0 || af.migrations;
        magicTabs.push({ key: 'jpa', label: (hasCacheOrMig ? 'Data, Cache & Migrations' : 'Data & SQL') + ' (' + dataCount + ')' });
      }
      if (showMessagingTab) {
        magicTabs.push({ key: 'messaging', label: 'Outbound & Messaging (' + msgOutCount + ')' });
      }
      if (showEcoTab) {
        magicTabs.push({ key: 'ecosystem', label: 'Batch, GraphQL, AI & Tests (' + ecoCount + ')' });
      }
      if (!magicTabs.some((t) => t.key === subView.magic)) {
        subView.magic = 'ioc';
      }

      renderSubBar('magic-sub-bar', 'magic', magicTabs);
      const body = document.getElementById('magic-body');
      body.textContent = '';

      if (subView.magic === 'deps') {
        renderDependenciesExplorer(body, depModel);
        return;
      }

      if (subView.magic === 'ioc') {
        const userCnt = (vizState.creationOrder || []).length;
        const autoCnt = (vizState.autoBeans || []).length;
        const orderCard = document.createElement('div'); orderCard.className = 'card';
        const topRow = document.createElement('div'); topRow.className = 'row'; topRow.style.justifyContent = 'space-between'; topRow.style.marginBottom = '8px';
        const h2 = document.createElement('h2'); h2.style.margin = '0';
        h2.textContent = 'IoC Beans (' + (userCnt + autoCnt) + ' total: ' + userCnt + ' user • ' + autoCnt + ' auto-created)';

        const originPills = document.createElement('div'); originPills.className = 'sub-pills';
        [
          ['all', 'All (' + (userCnt + autoCnt) + ')'],
          ['user', 'User-Created (' + userCnt + ')'],
          ['auto', 'Auto-Created (' + autoCnt + ')'],
        ].forEach(([modeKey, lbl]) => {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = lbl;
          if (iocBeanOrigin === modeKey) b.className = 'active';
          b.addEventListener('click', () => { iocBeanOrigin = modeKey; renderMagicWorkspace(); });
          originPills.appendChild(b);
        });
        topRow.append(h2, originPills);
        orderCard.appendChild(topRow);

        const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.width = '100%'; searchIn.style.marginBottom = '8px';
        searchIn.placeholder = 'Filter beans by name, type, @stereotype, or auto-configuration...';
        searchIn.value = iocBeanSearch;
        orderCard.appendChild(searchIn);

        const tblHost = document.createElement('div');
        orderCard.appendChild(tblHost);
        const renderIocTable = () => {
          tblHost.textContent = '';
          const rows = getFilteredIocBeans();
          if (!rows.length) {
            const empty = document.createElement('div'); empty.className = 'muted'; empty.textContent = 'No matching Spring beans.';
            tblHost.appendChild(empty); return;
          }
          tblHost.appendChild(mkResponsiveTable('Spring IoC beans', ['Origin', 'Bean Type', 'Stereotype / Auto-Config', 'Wiring / Description'], (tb, headers) => {
            rows.slice(0, 150).forEach((r, rowIdx) => {
              const tr = document.createElement('tr');
              if (r.origin === 'auto') {
                tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'openBeanClass', fqn: r.fqn || r.typeName, typeName: r.typeName }));
              } else if (r.uri) {
                tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line, col: r.col }));
              }
              if (rowIdx >= 12) tr.className = 'defer-row';
              const c1 = document.createElement('td'); c1.dataset.label = headers[0];
              c1.appendChild(mkBadge(r.origin === 'user' ? 'User ' + r.order : r.order, r.origin === 'user' ? 'var(--green)' : 'var(--blue)'));
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = r.typeName;
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono muted'; c3.textContent = r.source;
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'muted'; c4.textContent = r.detail;
              tr.append(c1, c2, c3, c4); tb.appendChild(tr);
            });
          }));
        };
        searchIn.addEventListener('input', () => { iocBeanSearch = searchIn.value; renderIocTable(); });
        renderIocTable();
        body.appendChild(orderCard);

        const gCard = document.createElement('div'); gCard.className = 'card';
        const gh = document.createElement('h2'); gh.textContent = 'Spring Annotations Linked to Your Repo';
        gCard.appendChild(gh);
        const gt = document.createElement('table'); const gb = document.createElement('tbody');
        for (const item of vizState.annotationGuide) {
          const tr = document.createElement('tr');
          const c1 = document.createElement('td'); c1.className = 'mono'; c1.style.fontWeight = '700'; c1.textContent = item.name;
          const c2 = document.createElement('td'); c2.textContent = item.plainEnglish;
          const c3 = document.createElement('td');
          if (item.count > 0 && item.exampleUri) c3.appendChild(mkPill(item.count + '×', () => vscode.postMessage({ type: 'jump', uri: item.exampleUri, line: item.exampleLine || 0 })));
          else { c3.className = 'muted'; c3.textContent = '0'; }
          tr.append(c1, c2, c3); gb.appendChild(tr);
        }
        gt.appendChild(gb); gCard.appendChild(gt); body.appendChild(gCard);

        // Adaptive Feature Detection & Toggle Overview (Modern Web Guidance <details>)
        if (vizState.features && vizState.features.length) {
          const activeCnt = vizState.features.filter((f) => f.active).length;
          const offCnt = vizState.features.filter((f) => f.mode === 'off').length;
          const idleCnt = vizState.features.length - activeCnt - offCnt;
          const det = document.createElement('details'); det.className = 'mwg-details';
          const sum = document.createElement('summary');
          sum.append(
            document.createTextNode('Auto-Detected Spring Ecosystem Features '),
            mkBadge(activeCnt + ' active', 'var(--green)'),
            mkBadge(idleCnt + ' idle (zero overhead)', 'var(--muted)'),
            ...(offCnt ? [mkBadge(offCnt + ' disabled', 'var(--orange)')] : [])
          );
          det.appendChild(sum);
          const inner = document.createElement('div'); inner.className = 'stack'; inner.style.marginTop = '8px';
          const bar = document.createElement('div'); bar.className = 'row'; bar.style.justifyContent = 'space-between';
          const note = document.createElement('span'); note.className = 'muted';
          note.textContent = 'Features in AUTO mode only activate when detected in your workspace; disable any feature to skip parsing & UI completely.';
          const cfgBtn = document.createElement('button'); cfgBtn.type = 'button'; cfgBtn.className = 'primary';
          cfgBtn.textContent = 'Configure Feature Flags…';
          cfgBtn.addEventListener('click', () => vscode.postMessage({ type: 'configureFeatures' }));
          bar.append(note, cfgBtn);
          inner.appendChild(bar);
          inner.appendChild(mkResponsiveTable('Detected Spring Ultimate feature flags', ['Feature', 'Status', 'Mode'], (tb, headers) => {
            for (const f of vizState.features) {
              const tr = document.createElement('tr');
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.textContent = f.label; td1.title = f.description;
              const td2 = document.createElement('td'); td2.dataset.label = headers[1];
              td2.appendChild(mkBadge(
                f.mode === 'off' ? 'DISABLED' : f.active ? 'ACTIVE' : 'IDLE',
                f.mode === 'off' ? 'var(--orange)' : f.active ? 'var(--green)' : 'var(--muted)'
              ));
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted';
              td3.textContent = f.mode + (f.mode === 'auto' ? (f.detected ? ' (detected)' : ' (not in repo)') : '');
              tr.append(td1, td2, td3); tb.appendChild(tr);
            }
          }));
          det.appendChild(inner);
          body.appendChild(det);
        }
      } else if (subView.magic === 'conditions') {
        const card = document.createElement('div'); card.className = 'card';
        const head = document.createElement('div'); head.className = 'row'; head.style.justifyContent = 'space-between'; head.style.marginBottom = '10px';
        const h2 = document.createElement('h2'); h2.style.margin = '0'; h2.textContent = 'Active Profile: "' + m.activeProfile + '" — @Profile & @ConditionalOn* Matrix';
        const swBtn = document.createElement('button'); swBtn.type = 'button'; swBtn.textContent = 'Switch Profile…';
        swBtn.addEventListener('click', () => vscode.postMessage({ type: 'switchProfile' }));
        head.append(h2, swBtn); card.appendChild(head);

        if (!m.conditions.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @Profile or @ConditionalOn* annotations found — all ' + vizState.summary.beanCount + ' beans load unconditionally across profiles (' + vizState.summary.profiles.join(', ') + ').';
          card.appendChild(p);
        } else {
          card.appendChild(mkResponsiveTable('Workspace profile and conditional beans', ['Status', 'Target', 'Condition', 'Evaluation'], (tb, headers) => {
            m.conditions.forEach((c, rowIdx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (rowIdx >= 12) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }));
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.appendChild(mkBadge(c.status, c.status === 'ACTIVE' ? 'var(--green)' : c.status === 'SKIPPED' ? 'var(--muted)' : 'var(--blue)'));
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = c.targetClass + (c.targetMember ? '.' + c.targetMember : '');
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono'; c3.textContent = '@' + c.kind + '(' + c.expression + ')';
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'muted'; c4.textContent = c.reason;
              tr.append(c1, c2, c3, c4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(card);

        // Live /actuator/conditions searchable evaluation report when app is running!
        if (latestLive && latestLive.online && latestLive.conditions && latestLive.conditions.length) {
          const liveCard = document.createElement('div'); liveCard.className = 'card';
          const lh = document.createElement('h2');
          const pos = latestLive.conditions.filter((x) => x.matched).length;
          lh.textContent = 'Live /actuator/conditions Auto-Configuration Report (' + pos + ' positive / ' + (latestLive.conditions.length - pos) + ' negative)';
          const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.width = '100%'; searchIn.style.marginBottom = '8px';
          searchIn.placeholder = 'Filter auto-configurations (e.g. DataSource, WebFlux, Security, Kafka, Cache)...';
          searchIn.value = liveCondSearchQuery;
          const host = document.createElement('div');
          const drawConds = () => {
            host.textContent = '';
            liveCondSearchQuery = searchIn.value;
            const q = liveCondSearchQuery.trim().toLowerCase();
            const list = latestLive.conditions.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 80);
            host.appendChild(mkResponsiveTable('Live Spring Boot auto-configuration conditions', ['Match', 'Auto-Configuration', 'Reason'], (tb, headers) => {
              list.forEach((c, idx) => {
                const tr = document.createElement('tr');
                if (idx >= 12) tr.className = 'defer-row';
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(c.matched ? 'MATCHED' : 'SKIPPED', c.matched ? 'var(--green)' : 'var(--muted)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = c.name.split('.').pop() || c.name; td2.title = c.name;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'muted'; td3.textContent = (c.conditions || []).map((x) => x.message).filter(Boolean).slice(0, 2).join('; ') || '—';
                tr.append(td1, td2, td3); tb.appendChild(tr);
              });
            }));
          };
          searchIn.addEventListener('input', drawConds);
          drawConds();
          liveCard.append(lh, searchIn, host);
          body.appendChild(liveCard);
        }
      } else if (subView.magic === 'security') {
        const card = document.createElement('div'); card.className = 'card';
        const h2 = document.createElement('h2'); h2.textContent = 'Spring Security Filter Chain & Access Rules';
        card.appendChild(h2);
        if (!m.securityRules.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No SecurityFilterChain, requestMatchers, or @PreAuthorize/@Secured rules detected in this workspace.';
          card.appendChild(p);
        } else {
          const tbl = document.createElement('table'); const thead = document.createElement('thead'); const hr = document.createElement('tr');
          ['Kind', 'Route / Method', 'Access Policy', 'Declared In'].forEach((h) => { const th = document.createElement('th'); th.textContent = h; hr.appendChild(th); });
          thead.appendChild(hr); tbl.appendChild(thead);
          const tb = document.createElement('tbody');
          for (const r of m.securityRules) {
            const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
            tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line }));
            const c1 = document.createElement('td'); c1.textContent = r.kind;
            const c2 = document.createElement('td'); c2.className = 'mono'; c2.textContent = r.pattern;
            const c3 = document.createElement('td');
            const color = /permitAll/i.test(r.access) ? 'var(--green)' : /denyAll/i.test(r.access) ? 'var(--red)' : 'var(--blue)';
            c3.appendChild(mkBadge(r.access, color));
            const c4 = document.createElement('td'); c4.className = 'mono muted'; c4.textContent = r.enclosingClass + ':' + (r.line + 1);
            tr.append(c1, c2, c3, c4); tb.appendChild(tr);
          }
          tbl.appendChild(tb); card.appendChild(tbl);
        }
        body.appendChild(card);
      } else if (subView.magic === 'jpa') {
        for (const ins of [...(m.jpaInsights || []), ...(m.cacheInsights || [])]) {
          const box = document.createElement('div'); box.className = 'callout' + (ins.severity === 'warn' ? ' warn' : '');
          const t = document.createElement('strong'); t.textContent = (ins.severity === 'warn' ? '⚠ ' : 'ℹ ') + ins.title;
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = ins.detail;
          box.append(t, d); body.appendChild(box);
        }
        for (const txw of (m.deepTxWarnings || []).slice(0, 8)) {
          const box = document.createElement('div'); box.className = 'callout warn'; box.style.cursor = 'pointer';
          box.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: txw.uri, line: txw.line }));
          const t = document.createElement('strong'); t.textContent = '⚠ @' + txw.annotation + ' in ' + txw.enclosingClass + '.' + txw.methodName + '()';
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = txw.detail;
          box.append(t, d); body.appendChild(box);
        }

        // 1. Multi-Store Entities (@Entity, @Document, @RedisHash, JDBC/R2DBC)
        const card = document.createElement('div'); card.className = 'card';
        const h2 = document.createElement('h2'); h2.textContent = 'Multi-Store Entities, Fetch Strategies & Derived Queries';
        card.appendChild(h2);
        if (!m.entities.length && !m.jpaQueries.length && !(m.derivedQueries && m.derivedQueries.length)) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @Entity, @Document, @RedisHash, or repository query annotations detected in this workspace.';
          card.appendChild(p);
        } else {
          if (m.entities.length) {
            const grid = document.createElement('div'); grid.className = 'grid-auto';
            for (const ent of m.entities) {
              const box = document.createElement('div'); box.className = 'layer-box';
              const head = document.createElement('div'); head.className = 'layer-head'; head.style.borderColor = 'var(--blue)';
              const storeTag = ent.storeKind === 'mongo' ? '@Document' : ent.storeKind === 'redis' ? '@RedisHash' : ent.storeKind === 'jdbc-r2dbc' ? '@Table (JDBC/R2DBC)' : '@Entity';
              head.appendChild(mkPill(storeTag + ' ' + ent.entityName + (ent.tableName ? ' [' + ent.tableName + ']' : ''), () => vscode.postMessage({ type: 'jump', uri: ent.uri, line: ent.line })));
              box.appendChild(head);
              const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
              if (!ent.relations.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = ent.storeKind.toUpperCase() + ' model'; wrap.appendChild(sp); }
              else for (const r of ent.relations) wrap.appendChild(mkBadge('@' + r.relation + ' ' + r.fieldName + ' (' + r.fetchType + ')', r.fetchType === 'EAGER' ? 'var(--orange)' : 'var(--green)'));
              box.appendChild(wrap); grid.appendChild(box);
            }
            card.appendChild(grid);
          }
          if (m.derivedQueries && m.derivedQueries.length) {
            const dqWrap = document.createElement('div'); dqWrap.style.marginTop = '12px';
            dqWrap.appendChild(mkResponsiveTable('Derived Spring Data repository queries', ['Repository Method', 'Generated Query Breakdown'], (tb, headers) => {
              m.derivedQueries.forEach((dq, idx) => {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                if (idx >= 12) tr.className = 'defer-row';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: dq.uri, line: dq.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = dq.repositoryName + '.' + dq.methodName + '()';
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono muted'; td2.textContent = dq.breakdown;
                tr.append(td1, td2); tb.appendChild(tr);
              });
            }));
            card.appendChild(dqWrap);
          }
          if (m.jpaQueries.length) {
            const qw = document.createElement('div'); qw.className = 'pill-wrap'; qw.style.marginTop = '10px';
            for (const q of m.jpaQueries) qw.appendChild(mkPill('@' + q.kind + ' ' + q.enclosingClass + ':' + (q.line + 1), () => vscode.postMessage({ type: 'jump', uri: q.uri, line: q.line }), q.detail));
            card.appendChild(qw);
          }
        }
        body.appendChild(card);

        // 2. Spring Cache Map
        if (m.cacheOps && m.cacheOps.length) {
          const cCard = document.createElement('div'); cCard.className = 'card';
          const ch = document.createElement('h2'); ch.textContent = 'Spring Cache Operations (' + m.cacheOps.length + ')';
          cCard.appendChild(ch);
          cCard.appendChild(mkResponsiveTable('Spring cache operations', ['Annotation', 'Cache Names', 'SpEL Key', 'Location'], (tb, headers) => {
            m.cacheOps.forEach((co, idx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (idx >= 12) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: co.uri, line: co.line }));
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge('@' + co.kind, co.kind === 'CacheEvict' ? 'var(--orange)' : 'var(--purple)'));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = (co.cacheNames || []).join(', ') || '—';
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = co.spelKey || 'default';
              const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = co.enclosingClass + (co.memberName ? '.' + co.memberName + '()' : '');
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
          body.appendChild(cCard);
        }

        // 3. Flyway & Liquibase Schema Migrations Timeline (paired with live Actuator status!)
        const liveMigs = (latestLive && latestLive.online && latestLive.migrations) ? latestLive.migrations : [];
        if (migs.length || liveMigs.length) {
          const mCard = document.createElement('div'); mCard.className = 'card';
          const mh = document.createElement('h2'); mh.textContent = 'Schema Migrations Timeline (' + migs.length + ' workspace' + (liveMigs.length ? ' • ' + liveMigs.length + ' live Actuator' : '') + ')';
          mCard.appendChild(mh);
          const liveById = new Map(liveMigs.map((lm) => [lm.id, lm]));
          for (const mig of migs) {
            const det = document.createElement('details'); det.className = 'mwg-details';
            const sum = document.createElement('summary');
            const live = liveById.get(mig.id);
            sum.append(
              mkBadge(mig.tool.toUpperCase() + ' ' + mig.version, 'var(--cyan)'),
              document.createTextNode(' ' + mig.description + ' '),
              mkBadge(live ? live.state : (mig.ddlOps.length + ' DDL ops'), live ? (/SUCCESS|EXECUTED|APPLIED/i.test(live.state) ? 'var(--green)' : 'var(--orange)') : 'var(--muted)')
            );
            det.appendChild(sum);
            const inner = document.createElement('div'); inner.className = 'pill-wrap'; inner.style.marginTop = '8px';
            inner.appendChild(mkPill('Open ' + mig.fileName, () => vscode.postMessage({ type: 'jump', uri: mig.uri, line: mig.line })));
            for (const op of mig.ddlOps.slice(0, 12)) {
              inner.appendChild(mkPill(op.op + ' ' + op.target + ' (L' + (op.line + 1) + ')', () => vscode.postMessage({ type: 'jump', uri: mig.uri, line: op.line })));
            }
            det.appendChild(inner);
            mCard.appendChild(det);
          }
          body.appendChild(mCard);
        }
      } else if (subView.magic === 'messaging') {
        // Outbound HTTP Clients & Spring Cloud Gateway
        const obCard = document.createElement('div'); obCard.className = 'card';
        const obh = document.createElement('h2'); obh.textContent = 'Outbound HTTP Clients & Spring Cloud (' + ob.clients.length + ' clients • ' + ob.gatewayRoutes.length + ' gateway routes)';
        obCard.appendChild(obh);
        if (!ob.clients.length && !ob.gatewayRoutes.length && !ob.refreshScopeBeans.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @FeignClient, @HttpExchange, RestClient/WebClient/RestTemplate, or Spring Cloud Gateway routes detected.';
          obCard.appendChild(p);
        } else {
          if (ob.clients.length) {
            obCard.appendChild(mkResponsiveTable('Outbound HTTP clients', ['Client Type', 'Target / Base URL', 'Declared In', 'Endpoints'], (tb, headers) => {
              ob.clients.forEach((c, idx) => {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                if (idx >= 12) tr.className = 'defer-row';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(c.kind + (c.isLoadBalanced ? ' @LoadBalanced' : ''), 'var(--cyan)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = c.targetServiceOrUrl;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = c.enclosingClass + (c.fallback ? ' (fallback: ' + c.fallback + ')' : '');
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = c.methods.length ? c.methods.slice(0, 4).map((x) => x.httpMethod + ' ' + x.path).join(', ') : '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              });
            }));
          }
          if (ob.gatewayRoutes.length) {
            const gwh = document.createElement('h4'); gwh.style.marginTop = '12px'; gwh.textContent = 'Spring Cloud Gateway Routes';
            obCard.appendChild(gwh);
            obCard.appendChild(mkResponsiveTable('Spring Cloud Gateway routes', ['Route ID', 'Predicates', 'Target URI', 'Filters'], (tb, headers) => {
              for (const r of ob.gatewayRoutes) {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = r.id;
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = (r.predicates || []).join(', ') || '—';
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono'; td3.textContent = r.targetUri;
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'muted'; td4.textContent = (r.filters || []).join(', ') || '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              }
            }));
          }
          if (ob.refreshScopeBeans.length || ob.configImports.length) {
            const pw = document.createElement('div'); pw.className = 'pill-wrap'; pw.style.marginTop = '10px';
            for (const rs of ob.refreshScopeBeans) pw.appendChild(mkPill('@RefreshScope ' + rs.className + (rs.memberName ? '.' + rs.memberName : ''), () => vscode.postMessage({ type: 'jump', uri: rs.uri, line: rs.line })));
            for (const ci of ob.configImports) pw.appendChild(mkPill('config.import: ' + ci.value, () => vscode.postMessage({ type: 'jump', uri: ci.uri, line: ci.line })));
            obCard.appendChild(pw);
          }
        }
        body.appendChild(obCard);

        // Messaging & Events Topology (Producer <-> Channel <-> Consumer)
        const msgCard = document.createElement('div'); msgCard.className = 'card';
        const msgh = document.createElement('h2'); msgh.textContent = 'Messaging, Streams & Event Channels (' + msg.channels.length + ')';
        msgCard.appendChild(msgh);
        if (!msg.channels.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No Kafka, RabbitMQ, SQS, JMS, Spring Cloud Stream, or ApplicationEvent channels detected yet.';
          msgCard.appendChild(p);
        } else {
          msgCard.appendChild(mkResponsiveTable('Messaging producers and consumers', ['Broker', 'Topic / Queue / Event', 'Publishers', 'Consumers'], (tb, headers) => {
            msg.channels.forEach((ch, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(ch.broker.toUpperCase(), 'var(--purple)'));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = ch.channel;
              const td3 = document.createElement('td'); td3.dataset.label = headers[2];
              const pw1 = document.createElement('div'); pw1.className = 'pill-wrap';
              if (!ch.producers.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = 'External'; pw1.appendChild(sp); }
              else for (const p of ch.producers) pw1.appendChild(mkPill(p.enclosingClass + ':' + (p.line + 1), () => vscode.postMessage({ type: 'jump', uri: p.uri, line: p.line }), p.api));
              td3.appendChild(pw1);
              const td4 = document.createElement('td'); td4.dataset.label = headers[3];
              const pw2 = document.createElement('div'); pw2.className = 'pill-wrap';
              if (!ch.consumers.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = 'External'; pw2.appendChild(sp); }
              else for (const c of ch.consumers) pw2.appendChild(mkPill(c.enclosingClass + '.' + c.methodName + '()' + (c.txPhase ? ' [' + c.txPhase + ']' : ''), () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }), '@' + c.annotation));
              td4.appendChild(pw2);
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(msgCard);
      } else if (subView.magic === 'ecosystem') {
        // 1. Spring Batch Visual Job -> Step -> Reader/Processor/Writer
        if (batch.jobs.length || batch.steps.length || batch.components.length) {
          const bCard = document.createElement('div'); bCard.className = 'card';
          const bh = document.createElement('h2'); bh.textContent = 'Spring Batch Jobs & Steps (' + batch.jobs.length + ' jobs • ' + batch.steps.length + ' steps)';
          bCard.appendChild(bh);
          const stepByName = new Map(batch.steps.map((s) => [s.beanMethod, s]));
          for (const j of batch.jobs) {
            const flow = document.createElement('div'); flow.className = 'batch-flow'; flow.style.marginBottom = '8px';
            flow.appendChild(mkPill('Job: ' + j.jobName, () => vscode.postMessage({ type: 'jump', uri: j.uri, line: j.line })));
            for (const stRef of j.steps) {
              const st = stepByName.get(stRef);
              flow.appendChild(document.createTextNode('→'));
              const lbl = st ? 'Step: ' + st.stepName + (st.chunkSize ? ' (chunk=' + st.chunkSize + ')' : '') : 'Step: ' + stRef;
              flow.appendChild(mkPill(lbl, () => vscode.postMessage({ type: 'jump', uri: st ? st.uri : j.uri, line: st ? st.line : j.line })));
              if (st) {
                if (st.reader) flow.appendChild(mkBadge('R: ' + st.reader, 'var(--blue)'));
                if (st.processor) flow.appendChild(mkBadge('P: ' + st.processor, 'var(--green)'));
                if (st.writer) flow.appendChild(mkBadge('W: ' + st.writer, 'var(--orange)'));
                if (st.tasklet) flow.appendChild(mkBadge('Tasklet: ' + st.tasklet, 'var(--purple)'));
              }
            }
            bCard.appendChild(flow);
          }
          if (!batch.jobs.length && batch.steps.length) {
            const pw = document.createElement('div'); pw.className = 'pill-wrap';
            for (const st of batch.steps) pw.appendChild(mkPill('Step: ' + st.stepName + (st.chunkSize ? ' chunk=' + st.chunkSize : ''), () => vscode.postMessage({ type: 'jump', uri: st.uri, line: st.line })));
            bCard.appendChild(pw);
          }
          body.appendChild(bCard);
        }

        // 2. Spring AI Pipeline & Tools
        if (ai.components.length || ai.blockingWarnings.length) {
          const aiCard = document.createElement('div'); aiCard.className = 'card';
          const aih = document.createElement('h2'); aih.textContent = 'Spring AI Pipeline, Advisors & @Tool Functions (' + ai.components.length + ')';
          aiCard.appendChild(aih);
          for (const w of ai.blockingWarnings) {
            const c = document.createElement('div'); c.className = 'callout warn'; c.style.marginBottom = '8px';
            c.textContent = '⚠ ' + w.expression + ' inside ' + w.context + ' method ' + w.enclosingClass + '.' + w.methodName + '()';
            aiCard.appendChild(c);
          }
          const pw = document.createElement('div'); pw.className = 'pill-wrap';
          for (const comp of ai.components) {
            pw.appendChild(mkPill(comp.kind + ': ' + comp.name, () => vscode.postMessage({ type: 'jump', uri: comp.uri, line: comp.line }), comp.detail));
          }
          aiCard.appendChild(pw);
          body.appendChild(aiCard);
        }

        // 3. GraphQL & gRPC
        if (gql.operations.length || gql.schemaTypes.length || grpc.services.length || grpc.rpcs.length) {
          const apiCard = document.createElement('div'); apiCard.className = 'card';
          const apih = document.createElement('h2'); apih.textContent = 'GraphQL (' + gql.operations.length + ' ops) & gRPC (' + grpc.services.length + ' services, ' + grpc.rpcs.length + ' RPCs)';
          apiCard.appendChild(apih);
          const pw = document.createElement('div'); pw.className = 'pill-wrap';
          for (const op of gql.operations) {
            pw.appendChild(mkPill(
              'GraphQL ' + op.kind + ': ' + op.parentType + '.' + op.operationName + (op.hasNPlusOneRisk ? ' ⚠N+1' : ''),
              () => {
                if (op.kind === 'Query' || op.kind === 'Mutation') vscode.postMessage({ type: 'openGraphQl', kind: op.kind, operationName: op.operationName });
                else vscode.postMessage({ type: 'jump', uri: op.uri, line: op.line });
              },
              'Click Query/Mutation to execute in Quick HTTP Drawer'
            ));
          }
          for (const s of grpc.services) pw.appendChild(mkPill('gRPC @GrpcService ' + s.className, () => vscode.postMessage({ type: 'jump', uri: s.uri, line: s.line })));
          for (const r of grpc.rpcs) pw.appendChild(mkPill('rpc ' + r.serviceName + '.' + r.rpcName + '(' + r.requestType + ')→' + r.responseType, () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line })));
          apiCard.appendChild(pw);
          body.appendChild(apiCard);
        }

        // 4. Spring TestContext Cache Audit
        const tCard = document.createElement('div'); tCard.className = 'card';
        const th = document.createElement('h2');
        th.textContent = 'Spring TestContext Cache Intelligence (' + testAudit.suites.length + ' suites • ~' + testAudit.estimatedContextBoots + ' Spring context boots)';
        tCard.appendChild(th);
        for (const rec of testAudit.recommendations || []) {
          const box = document.createElement('div'); box.className = 'callout warn'; box.style.marginBottom = '8px';
          box.textContent = '⚠ ' + rec;
          tCard.appendChild(box);
        }
        if (!testAudit.suites.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No Spring test suites (@SpringBootTest, @WebMvcTest, @DataJpaTest, etc.) detected in src/test.';
          tCard.appendChild(p);
        } else {
          tCard.appendChild(mkResponsiveTable('Spring test suites and context cache groups', ['Test Class', 'Slice', 'Mocks / Containers', 'Action'], (tb, headers) => {
            testAudit.suites.forEach((s, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.style.cursor = 'pointer';
              td1.textContent = s.className; td1.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: s.uri, line: s.line }));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1];
              td2.appendChild(mkBadge(s.sliceKind + (s.hasDirtiesContext ? ' ⚠@DirtiesContext' : ''), s.hasDirtiesContext ? 'var(--red)' : 'var(--blue)'));
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'muted mono';
              const bits = [];
              if (s.mockBeans.length) bits.push('mocks:' + s.mockBeans.join(','));
              if (s.containers.length) bits.push('🐳' + s.containers.join(','));
              if (s.profiles.length) bits.push('profiles:' + s.profiles.join(','));
              td3.textContent = bits.join(' | ') || 'clean context';
              const td4 = document.createElement('td'); td4.dataset.label = headers[3];
              const runB = document.createElement('button'); runB.type = 'button'; runB.textContent = '▶ Run';
              runB.addEventListener('click', () => vscode.postMessage({ type: 'runTest', className: s.className }));
              td4.appendChild(runB);
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(tCard);

        // 5. Spring Modulith Modules
        const mod = vizState.modulith || { modules: [], violations: [] };
        if (mod.modules.length) {
          const mCard = document.createElement('div'); mCard.className = 'card';
          const mh = document.createElement('h2'); mh.textContent = 'Spring Modulith Boundaries (' + mod.modules.length + ' modules • ' + mod.violations.length + ' violations)';
          mCard.appendChild(mh);
          const pw = document.createElement('div'); pw.className = 'pill-wrap';
          for (const md of mod.modules) pw.appendChild(mkPill('@ApplicationModule ' + md.moduleName + ' (' + md.basePackage + ')', () => vscode.postMessage({ type: 'jump', uri: md.uri, line: md.line })));
          mCard.appendChild(pw);
          body.appendChild(mCard);
        }
      }
    }

    function renderDependenciesExplorer(body, depModel) {
      const cats = vizState.libCategories || {};
      const hero = document.createElement('div'); hero.className = 'hero-card';
      const topRow = document.createElement('div'); topRow.className = 'row'; topRow.style.justifyContent = 'space-between';
      const titleBox = document.createElement('div');
      const ht = document.createElement('strong'); ht.textContent = '📦 Java & Spring Dependencies & Connectors Explorer';
      const hd = document.createElement('div'); hd.className = 'muted'; hd.style.marginTop = '3px';
      const metaBits = [
        depModel.projectDeps.length + ' workspace deps',
        depModel.catalog.length + ' ecosystem field-guide profiles',
      ];
      if (depModel.springBootVersion) metaBits.push('Spring Boot ' + depModel.springBootVersion);
      if (depModel.javaVersion) metaBits.push('Java ' + depModel.javaVersion);
      if (depModel.buildTools && depModel.buildTools.length) metaBits.push(depModel.buildTools.join(' + ').toUpperCase());
      hd.textContent = metaBits.join(' • ');
      titleBox.append(ht, hd);

      const modeBtns = document.createElement('div'); modeBtns.className = 'row';
      const projBtn = document.createElement('button'); projBtn.type = 'button';
      projBtn.className = depViewMode === 'project' ? 'primary' : '';
      projBtn.textContent = 'My Project (' + depModel.projectDeps.length + ')';
      projBtn.addEventListener('click', () => { depViewMode = 'project'; depCategoryFilter = 'all'; renderMagicWorkspace(); });

      const guideBtn = document.createElement('button'); guideBtn.type = 'button';
      guideBtn.className = depViewMode === 'guide' ? 'primary' : '';
      guideBtn.textContent = 'Field Guide (' + depModel.catalog.length + ' Libs & Connectors)';
      guideBtn.addEventListener('click', () => { depViewMode = 'guide'; depCategoryFilter = 'all'; renderMagicWorkspace(); });
      modeBtns.append(projBtn, guideBtn);
      topRow.append(titleBox, modeBtns);

      // Search + Category Ribbon
      const controls = document.createElement('div'); controls.className = 'row'; controls.style.marginTop = '10px';
      const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.flex = '1';
      searchIn.placeholder = 'Search library, connector, protocol (HTTP, JDBC, Kafka, Redis, AOP), gotcha, or exception...';
      searchIn.value = depSearchQuery;
      controls.appendChild(searchIn);

      const sourceList = depViewMode === 'project' ? depModel.projectDeps : depModel.catalog;
      const catCounts = {};
      for (const item of sourceList) {
        catCounts[item.category] = (catCounts[item.category] || 0) + 1;
      }

      const ribbon = document.createElement('div'); ribbon.className = 'dep-ribbon';
      const allChip = document.createElement('button'); allChip.type = 'button';
      allChip.className = 'dep-cat-chip' + (depCategoryFilter === 'all' ? ' active' : '');
      allChip.textContent = '✨ All (' + sourceList.length + ')';
      allChip.addEventListener('click', () => { depCategoryFilter = 'all'; renderMagicWorkspace(); });
      ribbon.appendChild(allChip);

      for (const [catKey, meta] of Object.entries(cats)) {
        const cnt = catCounts[catKey] || 0;
        if (cnt === 0) continue;
        const ch = document.createElement('button'); ch.type = 'button';
        ch.className = 'dep-cat-chip' + (depCategoryFilter === catKey ? ' active' : '');
        ch.textContent = meta.emoji + ' ' + meta.label + ' (' + cnt + ')';
        ch.addEventListener('click', () => { depCategoryFilter = depCategoryFilter === catKey ? 'all' : catKey; renderMagicWorkspace(); });
        ribbon.appendChild(ch);
      }

      hero.append(topRow, controls, ribbon);
      body.appendChild(hero);

      const gridHost = document.createElement('div');
      body.appendChild(gridHost);

      const renderDepCards = () => {
        gridHost.textContent = '';
        const q = depSearchQuery.trim().toLowerCase();
        const filtered = sourceList.filter((item) => {
          if (depCategoryFilter !== 'all' && item.category !== depCategoryFilter) return false;
          if (!q) return true;
          const hay = [
            item.name, item.nickname, item.artifactId || '', item.groupId || '',
            item.protocol || '', item.tagline || '', item.underTheHood || '',
            ...(item.gotchas || []), ...(item.commonExceptions || []), ...(item.pullsIn || []),
          ].join(' ').toLowerCase();
          return hay.includes(q);
        });

        if (!filtered.length) {
          const empty = document.createElement('div'); empty.className = 'card muted';
          empty.textContent = depViewMode === 'project' && depModel.projectDeps.length === 0
            ? 'No pom.xml or build.gradle dependencies detected in this workspace yet — switch to "Field Guide" to browse all Java & Spring connectors!'
            : 'No libraries match your filter.';
          gridHost.appendChild(empty);
          return;
        }

        const grid = document.createElement('div'); grid.className = 'dep-grid';
        for (const item of filtered) {
          const libId = item.catalogId || item.id || '';
          const isFocused = Boolean(focusedDepLibId && libId === focusedDepLibId);
          const card = document.createElement('div');
          card.className = 'dep-card' + (isFocused ? ' focused' : '');
          card.style.borderTop = '2px solid ' + (item.color || 'var(--blue)');
          if (libId) card.setAttribute('data-dep-lib-id', libId);

          const head = document.createElement('div'); head.className = 'dep-card-head';
          const tw = document.createElement('div'); tw.className = 'dep-title-wrap';
          const em = document.createElement('span'); em.className = 'dep-emoji'; em.textContent = item.emoji || '📦';
          const tCol = document.createElement('div');
          const nm = document.createElement('div'); nm.className = 'dep-name'; nm.textContent = item.name;
          const nick = document.createElement('div'); nick.className = 'dep-nickname'; nick.textContent = '“' + item.nickname + '”';
          tCol.append(nm, nick);
          tw.append(em, tCol);

          const badgeCol = document.createElement('div'); badgeCol.className = 'row';
          if (depViewMode === 'project') {
            if (item.version) badgeCol.appendChild(mkBadge(item.version, 'var(--blue)'));
            if (item.scope && item.scope !== 'compile') badgeCol.appendChild(mkBadge(item.scope, 'var(--orange)'));
          } else {
            if (item.installed) badgeCol.appendChild(mkBadge('✓ In Project', 'var(--green)'));
            else badgeCol.appendChild(mkBadge(item.categoryLabel, item.color || 'var(--muted)'));
          }
          head.append(tw, badgeCol);
          card.appendChild(head);

          if (item.groupId && item.artifactId) {
            const coord = document.createElement('div'); coord.className = 'dep-coord';
            coord.textContent = item.groupId + ':' + item.artifactId;
            card.appendChild(coord);
          } else if (item.matchArtifacts && item.matchArtifacts.length) {
            const coord = document.createElement('div'); coord.className = 'dep-coord';
            coord.textContent = item.matchArtifacts.slice(0, 3).join(' • ');
            card.appendChild(coord);
          }

          if (item.protocol) {
            const pr = document.createElement('div'); pr.className = 'dep-proto';
            pr.textContent = '🔌 ' + item.protocol;
            card.appendChild(pr);
          }

          const tag = document.createElement('div'); tag.style.fontSize = '0.86em'; tag.textContent = item.tagline;
          card.appendChild(tag);

          // Live workspace telemetry strip on project cards
          const liveStrip = document.createElement('div'); liveStrip.className = 'pill-wrap';
          if (item.uri) {
            liveStrip.appendChild(mkPill(
              (item.buildTool === 'gradle' ? 'build.gradle' : 'pom.xml') + ':' + (item.line + 1),
              () => vscode.postMessage({ type: 'jump', uri: item.uri, line: item.line }),
              'Jump to dependency declaration'
            ));
          }
          if (item.matchedProps && item.matchedProps.length) {
            liveStrip.appendChild(mkBadge('⚙ ' + item.matchedProps.length + ' config keys', 'var(--cyan)'));
          }
          if (item.matchedBeans && item.matchedBeans.length) {
            liveStrip.appendChild(mkBadge('☕ ' + item.matchedBeans.length + ' files use it', 'var(--green)'));
          }
          if (item.matchedDocker && item.matchedDocker.length) {
            for (const d of item.matchedDocker) {
              liveStrip.appendChild(mkBadge('🐳 ' + d.name + (d.ports && d.ports.length ? ' :' + d.ports[0] : ''), 'var(--orange)'));
            }
          }
          if (liveStrip.childElementCount > 0) card.appendChild(liveStrip);

          // Expandable Deep-Dive Blueprint
          if (item.underTheHood || (item.gotchas && item.gotchas.length) || (item.matchedProps && item.matchedProps.length) || (item.matchedBeans && item.matchedBeans.length)) {
            const details = document.createElement('details'); details.className = 'dep-details';
            if (isFocused) details.open = true;
            const sum = document.createElement('summary');
            sum.textContent = 'Under the Hood, Auto-Config & Gotchas';
            details.appendChild(sum);

            if (item.underTheHood) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'How It Works Under the Hood';
              const p = document.createElement('div'); p.style.fontSize = '0.84em'; p.className = 'muted'; p.textContent = item.underTheHood;
              details.append(lbl, p);
            }

            if (item.pullsIn && item.pullsIn.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Transitive Stack';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const x of item.pullsIn) pw.appendChild(mkBadge(x, 'var(--fg)'));
              details.append(lbl, pw);
            }

            if (item.springAutoConfig && item.springAutoConfig.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Spring Boot Auto-Configuration';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const ac of item.springAutoConfig) pw.appendChild(mkBadge(ac, 'var(--green)'));
              details.append(lbl, pw);
            }

            if (item.matchedProps && item.matchedProps.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Configured in Your Repo';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const pr of item.matchedProps) {
                pw.appendChild(mkPill(pr.key + ' = ' + pr.value, () => vscode.postMessage({ type: 'jump', uri: pr.uri, line: pr.line })));
              }
              details.append(lbl, pw);
            }

            if (item.matchedBeans && item.matchedBeans.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Imported By Your Classes';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const b of item.matchedBeans) {
                pw.appendChild(mkPill(b.name, () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line })));
              }
              details.append(lbl, pw);
            }

            if (item.gotchas && item.gotchas.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Production Gotchas & Tuning';
              details.appendChild(lbl);
              for (const g of item.gotchas) {
                const gb = document.createElement('div'); gb.className = 'dep-gotcha'; gb.textContent = '⚠ ' + g;
                details.appendChild(gb);
              }
            }

            if (item.commonExceptions && item.commonExceptions.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Signature Exceptions';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const ex of item.commonExceptions) pw.appendChild(mkBadge(ex, 'var(--err)'));
              details.append(lbl, pw);
            }

            card.appendChild(details);
          }

          grid.appendChild(card);
        }
        gridHost.appendChild(grid);
      };

      searchIn.addEventListener('input', () => { depSearchQuery = searchIn.value; renderDepCards(); });
      renderDepCards();
    }

    // ==================== WORKSPACE 3: CONCURRENCY & RUNTIME ====================
    function initSimState() {
      simState = {
        tick: 0,
        carriers: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, reqId: null, mode: 'idle' })),
        reqs: Array.from({ length: simReqCount }, (_, i) => ({
          id: i + 1, phase: 'queued', remaining: 0, progress: 0, totalWork: 10, doneWork: 0, carrierId: null,
        })),
        lockOwner: null,
        dbPermits: 4,
      };
    }

    function stepSimulation() {
      if (!simState) initSimState();
      const s = simState;
      if (s.reqs.every((r) => r.phase === 'done')) { pauseAllTimers(); updateSimDom(); return; }
      s.tick++;
      for (const r of s.reqs) {
        if (r.phase === 'done' || r.phase === 'queued' || r.phase === 'lockWait') continue;
        r.remaining--; r.doneWork++;
        r.progress = Math.min(100, Math.round((r.doneWork / r.totalWork) * 100));
        if (r.remaining <= 0) {
          if (r.phase === 'cpu1') {
            if (simScenario === 'platform') {
              r.phase = 'io'; r.remaining = 6;
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'blocked';
            } else if (simScenario === 'virtual') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
              r.carrierId = null; r.phase = 'io'; r.remaining = 6;
            } else if (simScenario === 'pinning') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'pinned';
              if (s.lockOwner === null) { s.lockOwner = r.id; r.phase = 'io'; r.remaining = 6; }
              else r.phase = 'lockWait';
            } else if (simScenario === 'funnel') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
              r.carrierId = null;
              if (s.dbPermits > 0) { s.dbPermits--; r.phase = 'io'; r.remaining = 6; } else r.phase = 'lockWait';
            }
          } else if (r.phase === 'io') {
            if (simScenario === 'pinning' && s.lockOwner === r.id) s.lockOwner = null;
            if (simScenario === 'funnel') s.dbPermits++;
            if (r.carrierId !== null) {
              r.phase = 'cpu2'; r.remaining = 2;
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'cpu';
            } else {
              const free = s.carriers.find((c) => c.reqId === null);
              if (free) { free.reqId = r.id; free.mode = 'cpu'; r.carrierId = free.id; r.phase = 'cpu2'; r.remaining = 2; }
              else r.remaining = 1;
            }
          } else if (r.phase === 'cpu2') {
            r.phase = 'done'; r.progress = 100;
            const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
            r.carrierId = null;
          }
        }
      }
      if (simScenario === 'pinning' && s.lockOwner === null) {
        const w = s.reqs.find((r) => r.phase === 'lockWait');
        if (w) { s.lockOwner = w.id; w.phase = 'io'; w.remaining = 6; }
      } else if (simScenario === 'funnel') {
        while (s.dbPermits > 0) {
          const w = s.reqs.find((r) => r.phase === 'lockWait');
          if (!w) break;
          s.dbPermits--; w.phase = 'io'; w.remaining = 6;
        }
      }
      for (const c of s.carriers) {
        if (c.reqId !== null) continue;
        const nextReq = s.reqs.find((r) => r.phase === 'queued');
        if (!nextReq) break;
        c.reqId = nextReq.id; c.mode = 'cpu'; nextReq.carrierId = c.id; nextReq.phase = 'cpu1'; nextReq.remaining = 2;
      }
      updateSimDom();
    }

    function buildSimStageDom() {
      const carriersEl = document.getElementById('sim-carriers');
      const lanesEl = document.getElementById('sim-lanes');
      if (!carriersEl || !lanesEl || !simState) return;
      carriersEl.textContent = ''; lanesEl.textContent = '';
      const carrierRefs = simState.carriers.map(() => {
        const slot = document.createElement('div'); slot.className = 'carrier-slot';
        const l = document.createElement('span'); const r = document.createElement('span');
        slot.append(l, r); carriersEl.appendChild(slot);
        return { slot, l, r };
      });
      const extraSlot = document.createElement('div'); extraSlot.className = 'carrier-slot'; extraSlot.hidden = true;
      carriersEl.appendChild(extraSlot);
      const laneRefs = simState.reqs.map((r) => {
        const row = document.createElement('div'); row.className = 'req-lane';
        const lbl = document.createElement('span'); lbl.textContent = 'R#' + r.id;
        const track = document.createElement('div'); track.className = 'req-track';
        const fill = document.createElement('div'); fill.className = 'req-fill';
        track.appendChild(fill);
        const st = document.createElement('span');
        row.append(lbl, track, st); lanesEl.appendChild(row);
        return { fill, st };
      });
      simDom = {
        statsBar: document.getElementById('sim-stats-bar'),
        playBtn: document.getElementById('sim-play-btn'),
        carrierRefs, extraSlot, laneRefs, reqCount: simState.reqs.length,
      };
    }

    function updateSimDom() {
      if (!simState) return;
      if (!simDom || !simDom.carrierRefs[0]?.slot.isConnected || simDom.reqCount !== simState.reqs.length) buildSimStageDom();
      if (!simDom) return;
      const s = simState;
      let done = 0, queued = 0, inIo = 0, mounted = 0;
      for (const r of s.reqs) {
        if (r.phase === 'done') done++;
        else if (r.phase === 'queued' || r.phase === 'lockWait') queued++;
        else if (r.phase === 'io') inIo++;
      }
      for (const c of s.carriers) if (c.reqId !== null) mounted++;
      if (simDom.statsBar) simDom.statsBar.textContent = 'Tick ' + s.tick + ' • Done ' + done + '/' + s.reqs.length + ' • Mounted ' + mounted + '/4 • I/O ' + inIo + ' • Queued ' + queued;
      for (let i = 0; i < s.carriers.length; i++) {
        const c = s.carriers[i]; const ref = simDom.carrierRefs[i];
        ref.slot.className = 'carrier-slot' + (c.mode === 'cpu' ? ' busy' : c.mode === 'blocked' ? ' blocked' : c.mode === 'pinned' ? ' pinned' : '');
        ref.l.textContent = (simScenario === 'platform' ? 'OS Thread #' : 'Carrier #') + c.id;
        ref.r.textContent = c.reqId === null ? 'IDLE' : c.mode === 'cpu' ? 'R#' + c.reqId + ' CPU' : c.mode === 'pinned' ? 'R#' + c.reqId + ' PIN/LOCK' : 'R#' + c.reqId + ' I/O BLK';
      }
      if (simScenario === 'funnel') {
        simDom.extraSlot.hidden = false; simDom.extraSlot.className = 'carrier-slot ' + (s.dbPermits === 0 ? 'blocked' : 'busy');
        simDom.extraSlot.textContent = 'HikariCP / Bulkhead: ' + s.dbPermits + '/4 free';
      } else if (simScenario === 'pinning') {
        simDom.extraSlot.hidden = false; simDom.extraSlot.className = 'carrier-slot ' + (s.lockOwner ? 'pinned' : '');
        simDom.extraSlot.textContent = s.lockOwner ? 'Monitor held by R#' + s.lockOwner : 'Singleton Monitor: FREE';
      } else simDom.extraSlot.hidden = true;

      for (let i = 0; i < s.reqs.length; i++) {
        const r = s.reqs[i]; const ref = simDom.laneRefs[i];
        ref.fill.style.width = r.progress + '%';
        ref.fill.style.background = r.phase === 'done' ? 'var(--green)' : r.phase === 'io' ? (simScenario === 'virtual' ? 'var(--blue)' : simScenario === 'pinning' ? 'var(--red)' : 'var(--orange)') : r.phase === 'lockWait' ? 'var(--red)' : r.phase === 'queued' ? 'var(--muted)' : 'var(--cyan)';
        ref.st.style.color = r.phase === 'done' ? 'var(--green)' : r.phase === 'lockWait' ? 'var(--red)' : 'var(--muted)';
        ref.st.textContent = r.phase === 'done' ? 'DONE' : r.phase === 'queued' ? 'QUEUED' : r.phase === 'lockWait' ? (simScenario === 'funnel' ? 'WAIT POOL' : 'BLOCKED') : r.phase === 'io' ? (simScenario === 'virtual' ? 'UNMOUNTED' : 'I/O WAIT') : 'CPU (C#' + r.carrierId + ')';
      }
      if (simDom.playBtn) simDom.playBtn.textContent = simTimer ? '⏸ Pause' : '▶ Run';
    }

    function renderConcurrencyWorkspace() {
      if (!vizState) return;
      const cm = vizState.concurrency;
      renderSubBar('conc-sub-bar', 'concurrency', [
        { key: 'topology', label: 'Pool & Lock Topology' },
        { key: 'sim', label: 'VT vs Platform Sim' },
        { key: 'live', label: 'Live Threads / jcmd / JFR' },
        { key: 'health', label: 'Health & Actuator' },
        { key: 'memory', label: 'JVM Memory & GC' },
      ]);
      const body = document.getElementById('conc-body');
      body.textContent = '';

      if (subView.concurrency === 'topology') {
        const hero = document.createElement('div'); hero.className = 'hero-card';
        hero.style.borderInlineStartColor = cm.virtualThreadsEnabled ? 'var(--cyan)' : 'var(--orange)';
        const ht = document.createElement('strong'); ht.textContent = cm.virtualThreadsEnabled ? '⚡ Virtual Threads ENABLED' : '🧵 Platform Thread Pools';
        const hd = document.createElement('div'); hd.className = 'muted';
        hd.textContent = cm.configPools.length + ' YAML pools • ' + cm.codeExecutors.length + ' code executors • ' + cm.threadHops.length + ' thread hops • ' + cm.locks.length + ' locks';
        hero.append(ht, hd); body.appendChild(hero);

        for (const f of cm.funnels || []) {
          const box = document.createElement('div'); box.className = 'callout' + (f.severity === 'warn' ? ' warn' : '');
          const t = document.createElement('strong'); t.textContent = (f.severity === 'warn' ? '⚠ ' : 'ℹ ') + f.title;
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = f.detail;
          box.append(t, d); body.appendChild(box);
        }

        const grid = document.createElement('div'); grid.className = 'grid-auto';
        const mkBox = (title, color, items) => {
          const box = document.createElement('div'); box.className = 'layer-box';
          const head = document.createElement('div'); head.className = 'layer-head'; head.style.borderColor = color;
          const t = document.createElement('span'); t.textContent = title;
          const c = document.createElement('span'); c.style.color = color; c.textContent = String(items.length);
          head.append(t, c);
          const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
          if (!items.length) { const s = document.createElement('span'); s.className = 'muted'; s.textContent = 'None detected'; wrap.appendChild(s); }
          else for (const it of items) wrap.appendChild(mkPill(it.label, it.onClick, it.title));
          box.append(head, wrap); grid.appendChild(box);
        };

        mkBox('Configured Pools', 'var(--cyan)', cm.configPools.map((p) => ({ label: p.name + ': ' + p.capacity, title: p.note, onClick: () => {} })));
        mkBox('Code Executors', 'var(--gold)', cm.codeExecutors.map((e) => ({ label: e.name + ' (' + e.enclosingClass + ':' + (e.line + 1) + ')', title: e.detail, onClick: () => vscode.postMessage({ type: 'jump', uri: e.uri, line: e.line }) })));
        mkBox('Thread Hops', 'var(--green)', [
          ...cm.threadHops.map((h) => ({ label: h.label + ' (' + h.enclosingClass + ':' + (h.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: h.uri, line: h.line }) })),
          ...cm.scheduledTriggers.map((st) => ({ label: st.label, onClick: () => vscode.postMessage({ type: 'jump', uri: st.uri, line: st.line }) })),
        ]);
        mkBox('Locks & Boundaries', 'var(--orange)', [
          ...(cm.contextBoundaries || []).map((b) => ({ label: (b.kind === 'transactionalThreadHop' ? '⚠ ' : '🧵 ') + b.enclosingClass + ':' + (b.line + 1) + ' ' + b.label, title: b.detail, onClick: () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line }) })),
          ...cm.locks.slice(0, 14).map((l) => ({ label: (l.hasBlockingNearby ? '⚠ ' : '🔒 ') + l.enclosingClass + ':' + (l.line + 1) + ' ' + l.target, onClick: () => vscode.postMessage({ type: 'jump', uri: l.uri, line: l.line }) })),
        ]);
        body.appendChild(grid);
      } else if (subView.concurrency === 'sim') {
        const card = document.createElement('div'); card.className = 'card sim-stage';
        const row = document.createElement('div'); row.className = 'row'; row.style.marginBottom = '10px';
        const scenSel = document.createElement('select'); scenSel.setAttribute('aria-label', 'Concurrency scenario');
        [
          ['virtual', '1. Virtual Threads (M:N Unmounting)'],
          ['platform', '2. Platform Thread Pool (OS Blocked)'],
          ['pinning', '3. Singleton synchronized / Pinning'],
          ['funnel', '4. Virtual Threads → 4-Slot DB Funnel'],
        ].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === simScenario) o.selected = true; scenSel.appendChild(o); });
        scenSel.addEventListener('change', () => { simScenario = scenSel.value; pauseAllTimers(); initSimState(); updateSimDom(); });
        const cntSel = document.createElement('select'); cntSel.setAttribute('aria-label', 'Request count');
        [8, 12, 16].forEach((n) => { const o = document.createElement('option'); o.value = String(n); o.textContent = n + ' reqs'; if (n === simReqCount) o.selected = true; cntSel.appendChild(o); });
        cntSel.addEventListener('change', () => { simReqCount = Number(cntSel.value); pauseAllTimers(); initSimState(); updateSimDom(); });
        const playBtn = document.createElement('button'); playBtn.id = 'sim-play-btn'; playBtn.type = 'button'; playBtn.className = 'primary'; playBtn.textContent = '▶ Run';
        playBtn.addEventListener('click', () => {
          if (simTimer) { pauseAllTimers(); return; }
          if (!simState || simState.reqs.every((r) => r.phase === 'done')) initSimState();
          simTimer = setInterval(stepSimulation, 240);
          updateSimDom();
        });
        const stepBtn = document.createElement('button'); stepBtn.type = 'button'; stepBtn.textContent = 'Step';
        stepBtn.addEventListener('click', () => { pauseAllTimers(); stepSimulation(); });
        const resetBtn = document.createElement('button'); resetBtn.type = 'button'; resetBtn.textContent = 'Reset';
        resetBtn.addEventListener('click', () => { pauseAllTimers(); initSimState(); updateSimDom(); });
        row.append(scenSel, cntSel, playBtn, stepBtn, resetBtn);
        const stats = document.createElement('div'); stats.id = 'sim-stats-bar'; stats.className = 'muted'; stats.style.marginBottom = '10px';
        const stage = document.createElement('div'); stage.className = 'sim-grid';
        const cCol = document.createElement('div'); cCol.id = 'sim-carriers';
        const lCol = document.createElement('div'); lCol.id = 'sim-lanes';
        stage.append(cCol, lCol);
        card.append(row, stats, stage);
        body.appendChild(card);
        if (!simState) initSimState();
        buildSimStageDom();
        updateSimDom();
      } else if (subView.concurrency === 'live') {
        const card = document.createElement('div'); card.className = 'card';
        const bar = document.createElement('div'); bar.className = 'row'; bar.style.marginBottom = '10px';
        const rBtn = document.createElement('button'); rBtn.type = 'button'; rBtn.className = 'primary'; rBtn.textContent = 'Refresh Actuator Threads';
        rBtn.addEventListener('click', () => vscode.postMessage({ type: 'refreshThreads' }));
        const jBtn = document.createElement('button'); jBtn.id = 'btn-jcmd-vt'; jBtn.type = 'button'; jBtn.textContent = '⚡ Virtual Thread Tree (jcmd)';
        jBtn.addEventListener('click', () => { jBtn.textContent = 'Capturing…'; vscode.postMessage({ type: 'captureJcmdVt' }); });
        const fBtn = document.createElement('button'); fBtn.id = 'btn-jfr-pin'; fBtn.type = 'button'; fBtn.textContent = '🔥 Record 6s VT Pinning (JFR)';
        fBtn.addEventListener('click', () => { fBtn.textContent = 'Recording 6s…'; fBtn.disabled = true; vscode.postMessage({ type: 'captureJfrPinning', durationSec: 6 }); });
        bar.append(rBtn, jBtn, fBtn); card.appendChild(bar);
        const rHost = document.createElement('div'); rHost.id = 'live-radar-host';
        const jHost = document.createElement('div'); jHost.id = 'jcmd-vt-host'; jHost.style.marginTop = '10px';
        const fHost = document.createElement('div'); fHost.id = 'jfr-pin-host'; fHost.style.marginTop = '10px';
        card.append(rHost, jHost, fHost); body.appendChild(card);
        renderThreadRadarInto(rHost); renderJcmdInto(jHost); renderJfrInto(fHost);
      } else if (subView.concurrency === 'health' || subView.concurrency === 'memory') {
        const bar = document.createElement('div'); bar.className = 'row';
        const rBtn = document.createElement('button'); rBtn.type = 'button'; rBtn.className = 'primary'; rBtn.textContent = 'Refresh Live';
        rBtn.addEventListener('click', () => vscode.postMessage({ type: 'refreshLive' }));
        const runBtn = document.createElement('button'); runBtn.type = 'button'; runBtn.textContent = '▶ Start / Attach App';
        runBtn.title = 'Attach if the app is already running, otherwise start Spring Boot in an auto-attached terminal';
        runBtn.addEventListener('click', () => vscode.postMessage({ type: 'runSpringApp' }));
        bar.append(rBtn, runBtn);
        if (subView.concurrency === 'memory') {
          const hBtn = document.createElement('button'); hBtn.id = 'btn-hist'; hBtn.type = 'button'; hBtn.textContent = 'Heap Class Histogram (jcmd)';
          hBtn.addEventListener('click', () => { hBtn.textContent = 'Capturing…'; vscode.postMessage({ type: 'captureHistogram' }); });
          bar.appendChild(hBtn);
        }
        body.appendChild(bar);

        if (subView.concurrency === 'health') {
          const card = document.createElement('div'); card.className = 'card';
          if (latestLive === null) {
            const h2 = document.createElement('h2'); h2.textContent = 'Checking Live Actuator…';
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Querying ' + vizState.summary.actuatorUrl + '…';
            card.append(h2, p); body.appendChild(card); return;
          }
          if (!latestLive.online) {
            const h2 = document.createElement('h2'); h2.textContent = 'App Offline';
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Actuator not reachable at ' + (latestLive.baseUrl || vizState.summary.actuatorUrl) + '. Start your Spring Boot app to view live runtime telemetry.';
            card.append(h2, p); body.appendChild(card); return;
          }
          const st = String((latestLive.health && latestLive.health.status) || 'UP');
          const head = document.createElement('div'); head.className = 'row';
          head.append(mkBadge('HEALTH: ' + st, st === 'UP' ? 'var(--green)' : 'var(--red)'));
          const info = document.createElement('span'); info.className = 'muted';
          info.textContent = latestLive.fetchedAt + ' • ' + (latestLive.metricNames ? latestLive.metricNames.length : 0) + ' metrics' + (latestLive.beans ? ' • ' + latestLive.beans.length + ' runtime beans' : '');
          head.appendChild(info); card.appendChild(head); body.appendChild(card);

          if (latestLive.circuitBreakers) {
            const cbCard = document.createElement('div'); cbCard.className = 'card';
            const ch = document.createElement('h2'); ch.textContent = 'Resilience4j Circuit Breakers';
            const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
            for (const [n, v] of Object.entries(latestLive.circuitBreakers)) {
              const s2 = String(v.state || 'UNKNOWN');
              wrap.appendChild(mkBadge(n + ': ' + s2 + (v.failureRate !== undefined ? ' (' + v.failureRate + ')' : ''), s2 === 'CLOSED' ? 'var(--green)' : s2 === 'HALF_OPEN' ? 'var(--orange)' : 'var(--red)'));
            }
            cbCard.append(ch, wrap); body.appendChild(cbCard);
          }

          if (latestLive.caches && latestLive.caches.length) {
            const cCard = document.createElement('div'); cCard.className = 'card';
            const headRow = document.createElement('div'); headRow.className = 'row'; headRow.style.justifyContent = 'space-between'; headRow.style.marginBottom = '8px';
            const ch = document.createElement('h2'); ch.style.margin = '0'; ch.textContent = 'Live Spring Caches (' + latestLive.caches.length + ')';
            const evAll = document.createElement('button'); evAll.type = 'button'; evAll.textContent = 'Evict All Caches';
            evAll.addEventListener('click', () => vscode.postMessage({ type: 'evictCache' }));
            headRow.append(ch, evAll);
            const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
            for (const c of latestLive.caches) {
              wrap.appendChild(mkPill('🗑 Evict ' + c.name + ' (' + c.cacheManager + ')', () => vscode.postMessage({ type: 'evictCache', cacheName: c.name }), 'DELETE /actuator/caches/' + c.name));
            }
            cCard.append(headRow, wrap); body.appendChild(cCard);
          }

          if (latestLive.scheduledTasks && latestLive.scheduledTasks.length) {
            const sCard = document.createElement('div'); sCard.className = 'card';
            const sh = document.createElement('h2'); sh.textContent = 'Live Scheduled Tasks (' + latestLive.scheduledTasks.length + ')';
            sCard.appendChild(sh);
            sCard.appendChild(mkResponsiveTable('Live scheduled tasks', ['Kind', 'Target', 'Schedule / Next Run'], (tb, headers) => {
              for (const t of latestLive.scheduledTasks) {
                const tr = document.createElement('tr');
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(t.kind, 'var(--orange)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = t.target.split('.').slice(-2).join('.');
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = (t.expression || (t.intervalMs ? t.intervalMs + 'ms' : '')) + (t.nextExecution ? ' • next ' + t.nextExecution : '');
                tr.append(td1, td2, td3); tb.appendChild(tr);
              }
            }));
            body.appendChild(sCard);
          }

          if (latestLive.httpExchanges && latestLive.httpExchanges.length) {
            const exCard = document.createElement('div'); exCard.className = 'card';
            const exh = document.createElement('h2'); exh.textContent = 'Recent Live HTTP Exchanges (' + latestLive.httpExchanges.length + ')';
            exCard.appendChild(exh);
            exCard.appendChild(mkResponsiveTable('Recent live HTTP exchanges', ['Method', 'URI', 'Status', 'Duration'], (tb, headers) => {
              latestLive.httpExchanges.slice(0, 30).forEach((ex, idx) => {
                const tr = document.createElement('tr');
                if (idx >= 12) tr.className = 'defer-row';
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = ex.method;
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = ex.uri;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.appendChild(mkBadge(String(ex.status), ex.status >= 500 ? 'var(--red)' : ex.status >= 400 ? 'var(--orange)' : 'var(--green)'));
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = ex.timeTakenMs !== undefined ? ex.timeTakenMs + ' ms' : '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              });
            }));
            body.appendChild(exCard);
          }
        } else {
          const card = document.createElement('div'); card.className = 'card';
          if (latestMemory === null) {
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Checking live JVM Heap, Metaspace & GC metrics…';
            card.appendChild(p); body.appendChild(card);
          } else if (!latestMemory.online) {
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = latestMemory.error || 'Start your Spring Boot app to inspect live Heap, Metaspace, and GC pauses.';
            card.appendChild(p); body.appendChild(card);
          } else {
            const h2 = document.createElement('h2'); h2.textContent = 'JVM Heap, Metaspace & GC (' + latestMemory.fetchedAt + ')';
            const heapLbl = document.createElement('div'); heapLbl.className = 'mono';
            heapLbl.textContent = 'Heap: ' + latestMemory.heapUsedMb + ' MB / ' + latestMemory.heapMaxMb + ' MB (' + latestMemory.heapPct + '%, committed ' + latestMemory.heapCommittedMb + ' MB)';
            const track = document.createElement('div'); track.className = 'meter-track';
            const fill = document.createElement('div'); fill.className = 'meter-fill';
            fill.style.width = latestMemory.heapPct + '%';
            fill.style.background = latestMemory.heapPct > 85 ? 'var(--red)' : latestMemory.heapPct > 65 ? 'var(--orange)' : 'var(--green)';
            track.appendChild(fill);
            const badges = document.createElement('div'); badges.className = 'pill-wrap'; badges.style.marginTop = '8px';
            badges.appendChild(mkBadge('Non-Heap/Metaspace: ' + latestMemory.nonHeapUsedMb + ' MB', 'var(--blue)'));
            if (latestMemory.gcPauseCount !== undefined) badges.appendChild(mkBadge('GC Pauses: ' + latestMemory.gcPauseCount + ' (max ' + (latestMemory.gcPauseMaxMs || 0) + ' ms)', 'var(--orange)'));
            if (latestMemory.processCpuPct !== undefined) badges.appendChild(mkBadge('Process CPU: ' + latestMemory.processCpuPct + '%', 'var(--cyan)'));
            if (latestMemory.uptimeSec !== undefined) badges.appendChild(mkBadge('Uptime: ' + latestMemory.uptimeSec + 's', 'var(--muted)'));
            card.append(h2, heapLbl, track, badges); body.appendChild(card);
          }
          if (latestHistogram) {
            const hCard = document.createElement('div'); hCard.className = 'card';
            const hh = document.createElement('h2');
            hh.textContent = latestHistogram.ok ? 'Top Heap Allocators (jcmd PID ' + latestHistogram.pid + ' • total ' + (latestHistogram.totalMb || '?') + ' MB)' : 'Heap Class Histogram Unavailable';
            hCard.appendChild(hh);
            if (!latestHistogram.ok) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = latestHistogram.error || ''; hCard.appendChild(p); }
            else {
              const tbl = document.createElement('table'); const tb = document.createElement('tbody');
              for (const e of latestHistogram.entries) {
                const tr = document.createElement('tr');
                ['#' + e.rank, e.bytesMb + ' MB', e.instances.toLocaleString() + ' inst', e.className].forEach((v) => { const td = document.createElement('td'); td.className = 'mono'; td.textContent = v; tr.appendChild(td); });
                tb.appendChild(tr);
              }
              tbl.appendChild(tb); hCard.appendChild(tbl);
            }
            body.appendChild(hCard);
          }
        }
      }
    }

    function renderThreadRadarInto(host) {
      if (!host) return;
      host.textContent = '';
      if (!latestRadar || !latestRadar.online) {
        const d = document.createElement('div'); d.className = 'muted';
        d.textContent = (latestRadar && latestRadar.error) || 'Click "Refresh Actuator Threads" while your Spring Boot app is running.';
        host.appendChild(d); return;
      }
      const row = document.createElement('div'); row.className = 'pill-wrap'; row.style.marginBottom = '10px';
      row.append(
        mkBadge('Threads: ' + latestRadar.totalThreads, 'var(--fg)'),
        mkBadge('RUN: ' + (latestRadar.stateTotals.RUNNABLE || 0), 'var(--green)'),
        mkBadge('WAIT: ' + (latestRadar.stateTotals.WAITING || 0), 'var(--blue)'),
        mkBadge('TIMED: ' + (latestRadar.stateTotals.TIMED_WAITING || 0), 'var(--orange)'),
        mkBadge('BLK: ' + (latestRadar.stateTotals.BLOCKED || 0), latestRadar.stateTotals.BLOCKED ? 'var(--red)' : 'var(--muted)')
      );
      for (const [k, v] of Object.entries(latestRadar.metrics || {})) row.appendChild(mkBadge(k + ': ' + v, 'var(--cyan)'));
      host.appendChild(row);

      if (latestRadar.contention && latestRadar.contention.length) {
        const hasDl = latestRadar.deadlocks && latestRadar.deadlocks.length > 0;
        const cBox = document.createElement('div'); cBox.className = 'callout ' + (hasDl ? 'danger' : 'warn'); cBox.style.marginBottom = '10px';
        const ct = document.createElement('strong'); ct.textContent = hasDl ? '🚨 DEADLOCK DETECTED' : '🔒 Live Lock-Wait Graph (' + latestRadar.contention.length + ' blocked)';
        cBox.appendChild(ct);
        const NS = 'http://www.w3.org/2000/svg';
        const edges = latestRadar.contention.slice(0, 8);
        const svgEl = document.createElementNS(NS, 'svg');
        svgEl.setAttribute('viewBox', '0 0 680 ' + Math.max(60, edges.length * 44 + 12));
        svgEl.style.width = '100%'; svgEl.style.maxHeight = '240px'; svgEl.style.marginTop = '6px';
        const dlSet = new Set((latestRadar.deadlocks || []).flat());
        edges.forEach((e, idx) => {
          const y = 10 + idx * 44;
          const cyc = dlSet.has(e.blockedThread) && dlSet.has(e.ownerThread);
          const col = cyc ? '#c4716d' : '#c79a5e';
          const mkR = (x, txt, sc) => {
            const g = document.createElementNS(NS, 'g');
            if (e.appFrame) { g.style.cursor = 'pointer'; g.addEventListener('click', () => vscode.postMessage({ type: 'jumpFrame', frame: e.appFrame })); }
            const r = document.createElementNS(NS, 'rect'); r.setAttribute('x', String(x)); r.setAttribute('y', String(y)); r.setAttribute('width', '200'); r.setAttribute('height', '30'); r.setAttribute('rx', '6'); r.setAttribute('fill', 'var(--vscode-editor-background)'); r.setAttribute('stroke', sc); r.setAttribute('stroke-width', '1.5');
            const t = document.createElementNS(NS, 'text'); t.setAttribute('x', String(x + 8)); t.setAttribute('y', String(y + 19)); t.setAttribute('fill', 'var(--vscode-editor-foreground)'); t.setAttribute('font-size', '11'); t.setAttribute('font-family', 'monospace');
            t.textContent = txt.length > 25 ? txt.slice(0, 24) + '…' : txt;
            g.append(r, t); return g;
          };
          const ln = document.createElementNS(NS, 'line'); ln.setAttribute('x1', '200'); ln.setAttribute('y1', String(y + 15)); ln.setAttribute('x2', '470'); ln.setAttribute('y2', String(y + 15)); ln.setAttribute('stroke', col); ln.setAttribute('stroke-width', '2'); if (cyc) ln.setAttribute('stroke-dasharray', '5 3');
          const lbl = document.createElementNS(NS, 'text'); lbl.setAttribute('x', '335'); lbl.setAttribute('y', String(y + 10)); lbl.setAttribute('text-anchor', 'middle'); lbl.setAttribute('fill', col); lbl.setAttribute('font-size', '10'); lbl.setAttribute('font-family', 'monospace');
          lbl.textContent = (cyc ? 'DEADLOCK: ' : 'waits ') + (e.lockName.split('.').pop() || e.lockName).slice(0, 26);
          svgEl.append(mkR(0, e.blockedThread, col), ln, lbl, mkR(470, e.ownerThread, '#6c96bd'));
        });
        cBox.appendChild(svgEl); host.appendChild(cBox);
      }

      const poolsWrap = document.createElement('div');
      if (latestRadar.pools.length > 1) {
        const ctrlRow = document.createElement('div');
        ctrlRow.className = 'row';
        ctrlRow.style.marginBottom = '6px';
        const toggleAllBtn = document.createElement('button');
        toggleAllBtn.type = 'button';
        toggleAllBtn.setAttribute('aria-expanded', 'false');
        toggleAllBtn.textContent = 'Expand all pools';
        toggleAllBtn.addEventListener('click', () => {
          const expand = toggleAllBtn.getAttribute('aria-expanded') !== 'true';
          poolsWrap.querySelectorAll('details.pool-details').forEach((d) => { d.open = expand; });
          toggleAllBtn.setAttribute('aria-expanded', String(expand));
          toggleAllBtn.textContent = expand ? 'Collapse all pools' : 'Expand all pools';
        });
        poolsWrap.addEventListener('toggle', () => {
          const all = [...poolsWrap.querySelectorAll('details.pool-details')];
          const allOpen = all.length > 0 && all.every((d) => d.open);
          toggleAllBtn.setAttribute('aria-expanded', String(allOpen));
          toggleAllBtn.textContent = allOpen ? 'Collapse all pools' : 'Expand all pools';
        }, true);
        ctrlRow.appendChild(toggleAllBtn);
        host.appendChild(ctrlRow);
      }

      for (const pool of latestRadar.pools) {
        const det = document.createElement('details'); det.className = 'pool-details';
        const sum = document.createElement('summary');
        const nm = document.createElement('span'); nm.textContent = pool.poolName + ' (' + pool.total + ')';
        const bar = document.createElement('div'); bar.className = 'swim-bar';
        [['swim-run', pool.runnable], ['swim-wait', pool.waiting], ['swim-timed', pool.timedWaiting], ['swim-block', pool.blocked]].forEach(([cls, cnt]) => {
          if (!cnt) return;
          const d = document.createElement('div'); d.className = cls; d.style.width = ((cnt / Math.max(1, pool.total)) * 100) + '%'; bar.appendChild(d);
        });
        const cnts = document.createElement('span'); cnts.className = 'muted'; cnts.style.fontWeight = '400';
        cnts.textContent = 'R:' + pool.runnable + ' W:' + pool.waiting + ' TW:' + pool.timedWaiting + (pool.blocked ? ' BLK:' + pool.blocked : '');
        sum.append(nm, bar, cnts); det.appendChild(sum);
        const tbl = document.createElement('table'); tbl.style.marginTop = '6px'; const tb = document.createElement('tbody');
        for (const th of pool.threads) {
          const tr = document.createElement('tr');
          const c1 = document.createElement('td'); c1.className = 'mono'; c1.textContent = th.name;
          const c2 = document.createElement('td'); c2.style.color = th.state === 'RUNNABLE' ? 'var(--green)' : th.state === 'BLOCKED' ? 'var(--red)' : th.state === 'TIMED_WAITING' ? 'var(--orange)' : 'var(--blue)'; c2.textContent = th.state;
          const c3 = document.createElement('td'); c3.className = 'mono'; c3.style.color = th.appFrame ? 'var(--blue)' : 'var(--muted)';
          if (th.appFrame) { c3.style.cursor = 'pointer'; c3.addEventListener('click', () => vscode.postMessage({ type: 'jumpFrame', frame: th.appFrame })); }
          c3.textContent = th.appFrame || th.topFrame || '';
          tr.append(c1, c2, c3); tb.appendChild(tr);
        }
        tbl.appendChild(tb); det.appendChild(tbl); poolsWrap.appendChild(det);
      }
      host.appendChild(poolsWrap);
    }

    function renderJcmdInto(host) {
      const btn = document.getElementById('btn-jcmd-vt'); if (btn) btn.textContent = '⚡ Virtual Thread Tree (jcmd)';
      if (!host || !latestJcmd) return;
      host.textContent = '';
      const box = document.createElement('div'); box.className = 'callout' + (latestJcmd.ok ? '' : ' warn');
      const t = document.createElement('strong');
      if (!latestJcmd.ok) { t.textContent = 'jcmd Virtual Threads Unavailable'; const m = document.createElement('div'); m.className = 'muted'; m.textContent = latestJcmd.error || ''; box.append(t, m); host.appendChild(box); return; }
      t.textContent = '⚡ Virtual Thread Containers (PID ' + latestJcmd.pid + ' • ' + latestJcmd.totalThreads + ' threads)';
      box.appendChild(t);
      for (const c of latestJcmd.containers) {
        const det = document.createElement('details'); det.className = 'pool-details'; det.style.marginTop = '6px';
        const sum = document.createElement('summary'); sum.textContent = c.name + ' (' + c.threadCount + ')';
        det.appendChild(sum);
        if (c.sampleThreads.length) {
          const pre = document.createElement('pre');
          pre.textContent = c.sampleThreads.map((th) => '#' + th.tid + ' ' + th.name + ' — ' + (th.appFrame || th.topFrame)).join('\\n');
          det.appendChild(pre);
        }
        box.appendChild(det);
      }
      host.appendChild(box);
    }

    function renderJfrInto(host) {
      const btn = document.getElementById('btn-jfr-pin'); if (btn) { btn.textContent = '🔥 Record 6s VT Pinning (JFR)'; btn.disabled = false; }
      if (!host || !latestJfr) return;
      host.textContent = '';
      const box = document.createElement('div'); box.className = 'callout' + (latestJfr.ok && latestJfr.pinnedCount === 0 ? '' : ' warn');
      const t = document.createElement('strong');
      if (!latestJfr.ok) { t.textContent = 'JFR Trace Unavailable'; const m = document.createElement('div'); m.className = 'muted'; m.textContent = latestJfr.error || ''; box.append(t, m); host.appendChild(box); return; }
      t.textContent = '🔥 JFR Pinning & Contention (' + latestJfr.durationSec + 's • pinned=' + latestJfr.pinnedCount + ', monitor=' + latestJfr.monitorContentionCount + ')';
      box.appendChild(t);
      if (latestJfr.events.length) {
        const tbl = document.createElement('table'); tbl.style.marginTop = '6px'; const tb = document.createElement('tbody');
        for (const ev of latestJfr.events.slice(0, 18)) {
          const tr = document.createElement('tr');
          const c1 = document.createElement('td'); c1.style.color = ev.kind === 'VirtualThreadPinned' ? 'var(--red)' : 'var(--orange)'; c1.style.fontWeight = '700'; c1.textContent = ev.kind === 'VirtualThreadPinned' ? 'VT PINNED' : 'MONITOR';
          const c2 = document.createElement('td'); c2.className = 'mono'; c2.textContent = ev.durationMs + ' ms';
          const c3 = document.createElement('td'); c3.className = 'mono'; c3.textContent = ev.threadName;
          const c4 = document.createElement('td'); c4.className = 'mono'; c4.style.color = ev.appFrame ? 'var(--blue)' : 'var(--muted)';
          if (ev.appFrame) { c4.style.cursor = 'pointer'; c4.addEventListener('click', () => vscode.postMessage({ type: 'jumpFrame', frame: ev.appFrame })); }
          c4.textContent = ev.appFrame || ev.topFrame;
          tr.append(c1, c2, c3, c4); tb.appendChild(tr);
        }
        tbl.appendChild(tb); box.appendChild(tbl);
      }
      host.appendChild(box);
    }
  `;
}
