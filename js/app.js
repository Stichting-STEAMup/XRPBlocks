/**
 * XRP Blocks — Main Application
 * Orchestrates Blockly workspace, WebSerial, and UI components.
 */

import { createXRPTheme } from './blockly/theme.js';
import { getToolboxDefinition, getFilteredToolbox } from './blockly/toolbox.js';
import { registerDrivetrainBlocks } from './blockly/blocks/drivetrain.js';
import { registerMotorBlocks } from './blockly/blocks/motors.js';
import { registerServoBlocks } from './blockly/blocks/servo.js';
import { registerSensorBlocks } from './blockly/blocks/sensors.js';
import { registerBoardBlocks } from './blockly/blocks/board.js';
import { registerDrivetrainGenerators } from './blockly/generators/drivetrain.js';
import { registerMotorGenerators } from './blockly/generators/motors.js';
import { registerServoGenerators } from './blockly/generators/servo.js';
import { registerSensorGenerators } from './blockly/generators/sensors.js';
import { registerBoardGenerators } from './blockly/generators/board.js';
import { registerCustomCategory } from './blockly/custom-category.js';
import { XRPSerial } from './serial/webserial.js';
import { XRPBluetooth } from './serial/webbluetooth.js';
import { Toolbar } from './ui/toolbar.js';
import { PythonPanel } from './ui/python-panel.js';
import { ConsolePanel } from './ui/console-panel.js';
import { XRP_TRANSLATIONS } from './ui/translations.js';
import { LessonManager } from './ui/lesson-manager.js';
import { LessonPickerModal } from './ui/lesson-picker-modal.js';
import { ConnectionModal } from './ui/connection-modal.js';
import { UnsupportedModal } from './ui/unsupported-modal.js';

class XRPBlocksApp {
  constructor() {
    this.workspace = null;
    this.serial = null;          // Assigned after user picks USB or BT
    this.connectionMode = null;  // 'usb' | 'bluetooth'
    this.pythonPanel = null;
    this.consolePanel = null;
    this.toolbar = null;
    this.lessonManager = null;
    this._pythonGenerator = null;
    this.lang = 'en';
  }

  /**
   * Initialize the entire application
   */
  init() {
    // Register custom category renderer
    registerCustomCategory();

    // Register all custom blocks
    this._registerBlocks();

    // Create and inject Blockly workspace
    this._initWorkspace();

    // Set up Python generator
    this._initGenerator();

    // Initialize UI components
    this._initUI();

    // Set up WebSerial callbacks (called after transport is chosen)
    // this._initSerial() is now called lazily in _handleConnect()

    // Set up workspace change listener for live code gen
    this._initLiveCodeGen();

    // Handle window resize
    this._initResize();

    // Load saved workspace from localStorage
    this._loadWorkspace();

    // Initial code generation
    this._generateCode();

    console.log('🤖 XRP Blocks IDE initialized');
  }

  // ── Language Support ──

  async loadLanguage() {
    // Detect default browser language (Dutch or English)
    let defaultLang = 'en';
    const browserLang = (navigator.language || navigator.userLanguage || '').toLowerCase();
    if (browserLang.startsWith('nl')) {
      defaultLang = 'nl';
    }

    this.lang = localStorage.getItem('xrp_blocks_language') || defaultLang;

    // Set the HTML lang attribute dynamically
    document.documentElement.setAttribute('lang', this.lang);

    try {
      await this._loadScript(`js/vendor/blockly/msg/${this.lang}.js`);
    } catch (err) {
      console.warn(`Failed to load language script for ${this.lang}, falling back to English.`, err);
      this.lang = 'en';
      await this._loadScript('js/vendor/blockly/msg/en.js');
      document.documentElement.setAttribute('lang', 'en');
    }
    const trans = XRP_TRANSLATIONS[this.lang] || XRP_TRANSLATIONS['en'];
    for (const key in trans) {
      Blockly.Msg[key] = trans[key];
    }
  }

  _loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`Failed to load script: ${src}`));
      document.head.appendChild(script);
    });
  }

  _applyLanguageToDOM() {
    const i18nElements = document.querySelectorAll('[data-i18n]');
    i18nElements.forEach(el => {
      const key = el.getAttribute('data-i18n');
      const translation = Blockly.Msg[key];
      if (translation) {
        el.textContent = translation;
      }
    });

    const tooltipElements = document.querySelectorAll('[data-i18n-tooltip]');
    tooltipElements.forEach(el => {
      const key = el.getAttribute('data-i18n-tooltip');
      const translation = Blockly.Msg[key];
      if (translation) {
        el.setAttribute('data-tooltip', translation);
      }
    });
  }

  _switchLanguage(lang) {
    if (lang === this.lang) return;
    this._autoSave();
    localStorage.setItem('xrp_blocks_language', lang);
    window.location.reload();
  }

  // ── Block Registration ──

  _registerBlocks() {
    registerDrivetrainBlocks();
    registerMotorBlocks();
    registerServoBlocks();
    registerSensorBlocks();
    registerBoardBlocks();
  }

  // ── Workspace ──

  _initWorkspace() {
    const theme = createXRPTheme();
    const toolbox = getToolboxDefinition();

    this.workspace = Blockly.inject('blocklyDiv', {
      toolbox,
      theme,
      renderer: 'zelos',
      grid: {
        spacing: 25,
        length: 3,
        colour: '#E2E6EF',
        snap: true,
      },
      zoom: {
        controls: true,
        wheel: true,
        startScale: 0.9,
        maxScale: 2,
        minScale: 0.3,
        scaleSpeed: 1.1,
        pinch: true,
      },
      trashcan: true,
      move: {
        scrollbars: {
          horizontal: true,
          vertical: true,
        },
        drag: true,
        wheel: true,
      },
      sounds: true,
      media: 'js/vendor/blockly/media/',
    });
  }

  // ── Python Generator ──

  _initGenerator() {
    const pythonModule = window.python || window.blocklyPython;
    if (!pythonModule || !pythonModule.pythonGenerator) {
      console.error('Failed to find Blockly Python generator module.');
      this._showToast('Failed to load Python generator module', 'error');
      return;
    }

    this._pythonGenerator = pythonModule.pythonGenerator;

    // Register XRP-specific generators
    registerDrivetrainGenerators(pythonModule);
    registerMotorGenerators(pythonModule);
    registerServoGenerators(pythonModule);
    registerSensorGenerators(pythonModule);
    registerBoardGenerators(pythonModule);
  }

  _generateCode() {
    if (!this.workspace || !this._pythonGenerator) return '';

    try {
      this._pythonGenerator.init(this.workspace);

      // Generate procedure definitions from top-level function blocks
      // (their generators return null and populate generator.definitions_)
      const topBlocks = this.workspace.getTopBlocks(true);
      for (const block of topBlocks) {
        if (block.type === 'procedures_defnoreturn' || block.type === 'procedures_defreturn') {
          this._pythonGenerator.blockToCode(block);
        }
      }

      // Generate main program code starting from the xrp_start block
      const startBlocks = this.workspace.getBlocksByType('xrp_start', false);
      let code = '';

      if (startBlocks.length > 0) {
        code = this._pythonGenerator.blockToCode(startBlocks[0]);
      }

      code = this._pythonGenerator.finish(code);

      // Prepend selective imports if we generated any actual code
      if (code.trim()) {
        const cleaned = code.replace(/^\n+/, '').replace(/\n+$/, '');
        const importLine = this._buildImportLine(cleaned);
        code = importLine + '\n\n' + cleaned;
      } else {
        code = '';
      }

      this.pythonPanel?.update(code);
      return code;
    } catch (err) {
      console.error('Code generation error:', err);
      return '';
    }
  }

  /**
   * Scan the generated Python code and produce a selective import line that
   * only pulls in the XRPLib objects that are actually referenced. This
   * prevents background threads (e.g. in imu.py and encoded_motor.py) from
   * starting when those objects are not needed by the program.
   *
   * @param {string} code - Generated Python code (without the import line)
   * @returns {string} - e.g. "from XRPLib.defaults import board, drivetrain"
   */
  _buildImportLine(code) {
    // Ordered list of [identifier, regex] pairs.
    // The regex checks that the identifier appears as a standalone word in the code.
    const XRPLIB_OBJECTS = [
      'board',
      'drivetrain',
      'left_motor',
      'right_motor',
      'motor_three',
      'motor_four',
      'imu',
      'rangefinder',
      'reflectance',
      'servo_one',
      'servo_two',
      'servo_three',
      'servo_four'
    ];

    const needed = XRPLIB_OBJECTS.filter(name => {
      // Match the identifier as a whole word (not inside another identifier)
      return new RegExp(`\\b${name}\\b`).test(code);
    });

    if (needed.length === 0) {
      // Fallback: no recognised objects — use the safe minimal import
      return 'from XRPLib.defaults import board';
    }

    return `from XRPLib.defaults import ${needed.join(', ')}`;
  }

  // ── UI Components ──

  _initUI() {
    // Apply translations to DOM elements
    this._applyLanguageToDOM();

    // Language dropdown selection
    const selectLang = document.getElementById('select-lang');
    if (selectLang) {
      selectLang.value = this.lang;
      selectLang.addEventListener('change', (e) => {
        this._switchLanguage(e.target.value);
      });
    }

    // Python preview panel
    const pythonEl = document.getElementById('python-code');
    this.pythonPanel = new PythonPanel(pythonEl);

    // Console panel
    const consoleEl = document.getElementById('console-output');
    this.consolePanel = new ConsolePanel(consoleEl, {
      onAutoScrollChange: (enabled) => this._updateAutoScrollButton(enabled),
    });

    // Toolbar
    this.toolbar = new Toolbar({
      onConnect: () => this._handleConnect(),
      onRun: () => this._handleRun(),
      onStop: () => this._handleStop(),
      onDeploy: () => this._handleDeploy(),
      onSave: () => this._saveWorkspace(),
      onLoad: () => this._loadFromFile(),
      onLoadLesson: () => this._openLessonPicker(),
    });

    // Lesson manager
    this.lessonManager = new LessonManager({
      onToolboxChange: (filter) => this._applyFilteredToolbox(filter),
      onLoadTemplate: (state) => this._loadTemplateWorkspace(state),
      onResize: () => Blockly.svgResize(this.workspace),
    });

    // Bottom panel tabs
    this._initPanelTabs();

    // Copy button
    document.getElementById('btn-copy-code')?.addEventListener('click', async () => {
      const success = await this.pythonPanel.copyToClipboard();
      if (success) this._showToast(Blockly.Msg['MSG_COPIED'] || 'Code copied!');
    });

    // Console clear
    document.getElementById('btn-clear-console')?.addEventListener('click', () => {
      this.consolePanel.clear();
    });

    // Console copy
    document.getElementById('btn-copy-console')?.addEventListener('click', async () => {
      const success = await this.consolePanel.copyToClipboard();
      if (success) this._showToast(Blockly.Msg['MSG_CONSOLE_COPIED'] || 'Console copied!');
    });

    // Console auto-scroll toggle
    document.getElementById('btn-autoscroll')?.addEventListener('click', () => {
      this.consolePanel.toggleAutoScroll();
    });

    // Panel collapse toggle
    document.getElementById('btn-collapse-panel')?.addEventListener('click', () => {
      this._toggleBottomPanel();
    });
    document.getElementById('btn-collapse-panel-2')?.addEventListener('click', () => {
      this._toggleBottomPanel();
    });

    // Check transport support — disable connect button if neither is available
    const usbOk = XRPSerial.isSupported();
    const btOk = XRPBluetooth.isSupported();
    if (!usbOk && !btOk) {
      const connectBtn = document.getElementById('btn-connect');
      if (connectBtn) connectBtn.disabled = true;
      document.getElementById('btn-connect').title =
        Blockly.Msg['MSG_NOT_SUPPORTED'] || 'WebSerial/Bluetooth not supported — use Chrome or Edge';

      // Inform the user up front that this browser can't connect to the XRP.
      UnsupportedModal.show();
    }
  }

  _initPanelTabs() {
    const tabs = document.querySelectorAll('.bottom-panel__tab');

    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        const panel = document.querySelector('.bottom-panel');
        const isCollapsed = panel.classList.contains('collapsed');
        const isAlreadyActive = tab.classList.contains('active');

        if (isCollapsed) {
          // If panel is closed, clicking either tab opens it to that specific tab
          this._setPanelState(true, target);
        } else {
          // Panel is open
          if (isAlreadyActive) {
            // Clicking the active tab closes the panel (neither tab is active)
            this._setPanelState(false);
          } else {
            // Clicking a different tab switches to that tab (keeps panel open)
            this._setPanelState(true, target);
          }
        }
      });
    });
  }

  /** Reflect the console auto-scroll state on its toggle button. */
  _updateAutoScrollButton(enabled) {
    const btn = document.getElementById('btn-autoscroll');
    if (!btn) return;
    btn.classList.toggle('is-active', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
  }

  _toggleBottomPanel() {
    const panel = document.querySelector('.bottom-panel');
    const isCollapsed = panel.classList.contains('collapsed');

    if (isCollapsed) {
      // If closed, default to opening the python tab
      this._setPanelState(true, 'python');
    } else {
      // If open, close it
      this._setPanelState(false);
    }
  }

  _setPanelState(isOpen, targetTab = 'python') {
    const panel = document.querySelector('.bottom-panel');
    const tabs = document.querySelectorAll('.bottom-panel__tab');
    const views = document.querySelectorAll('.panel-view');

    if (isOpen) {
      panel.classList.remove('collapsed');

      tabs.forEach(t => {
        if (t.dataset.tab === targetTab) {
          t.classList.add('active');
        } else {
          t.classList.remove('active');
        }
      });

      views.forEach(v => {
        if (v.id === `panel-${targetTab}`) {
          v.classList.add('active');
        } else {
          v.classList.remove('active');
        }
      });

      // Update actions visibility
      const pythonActions = document.getElementById('python-actions');
      const consoleActions = document.getElementById('console-actions');
      if (pythonActions) pythonActions.style.display = targetTab === 'python' ? 'flex' : 'none';
      if (consoleActions) consoleActions.style.display = targetTab === 'console' ? 'flex' : 'none';

      // Update collapse button tooltip to indicate close behavior
      const collapseBtn1 = document.getElementById('btn-collapse-panel');
      const collapseBtn2 = document.getElementById('btn-collapse-panel-2');
      if (collapseBtn1) collapseBtn1.setAttribute('data-tooltip', 'Collapse panel');
      if (collapseBtn2) collapseBtn2.setAttribute('data-tooltip', 'Collapse panel');
    } else {
      panel.classList.add('collapsed');

      // Deactivate all tabs and views so neither is active when closed
      tabs.forEach(t => t.classList.remove('active'));
      views.forEach(v => v.classList.remove('active'));

      // Update collapse button tooltip to indicate open behavior
      const collapseBtn1 = document.getElementById('btn-collapse-panel');
      const collapseBtn2 = document.getElementById('btn-collapse-panel-2');
      if (collapseBtn1) collapseBtn1.setAttribute('data-tooltip', 'Expand panel');
      if (collapseBtn2) collapseBtn2.setAttribute('data-tooltip', 'Expand panel');
    }

    // Resize Blockly workspace after animation finishes
    setTimeout(() => {
      Blockly.svgResize(this.workspace);
    }, 320);
  }

  // ── WebSerial ──

  _initSerial() {
    this.serial.onConnect = () => {
      this.toolbar.setConnected(true, this.connectionMode || 'usb');
      this.consolePanel.appendSystem(Blockly.Msg['MSG_CONNECTED'] || '✓ Connected to XRP');
    };

    this.serial.onDisconnect = () => {
      this.toolbar.setConnected(false);
      this.toolbar.setRunning(false);
      this.consolePanel.appendSystem(Blockly.Msg['MSG_DISCONNECTED'] || '✗ Disconnected from XRP');
    };

    this.serial.onData = (text) => {
      this.consolePanel.appendData(text, 'received');
    };

    this.serial.onError = (err) => {
      this.consolePanel.appendError(`Error: ${err.message}`);
    };
  }

  async _handleConnect() {
    // If already connected, disconnect
    if (this.serial && this.serial.connected) {
      await this.serial.disconnect();
      return;
    }

    // Show the connection picker modal
    const mode = await ConnectionModal.pick();
    if (!mode) return; // user cancelled

    // Instantiate the appropriate transport
    this.connectionMode = mode;
    if (mode === 'bluetooth') {
      this.serial = new XRPBluetooth();
    } else {
      this.serial = new XRPSerial();
    }

    // Wire up the transport callbacks
    this._initSerial();

    try {
      await this.serial.connect();
    } catch (err) {
      this._showToast(
        (Blockly.Msg['MSG_CONNECT_FAILED'] || 'Failed to connect: ') + err.message,
        'error'
      );
      return;
    }

    // The board may already be mid-program from a previous session (e.g. it
    // autoran main.py on power-up). Try to regain the REPL now rather than
    // waiting for the user to hit Stop and hope a single Ctrl+C lands.
    if (this.serial.connected) {
      const atRepl = await this.serial.getToREPL();
      if (!atRepl) {
        const message = this.connectionMode === 'bluetooth'
          ? (Blockly.Msg['MSG_REGAINING_CONTROL_BLE'] || '⏳ Board was busy running a program — sent a stop signal, it will reboot and disconnect. Reconnect once it comes back.')
          : (Blockly.Msg['MSG_REGAINING_CONTROL_USB'] || '⚠ Board is still busy running a program and did not respond to Stop. Try again, or press the reset button on the board.');
        this.consolePanel.appendSystem(message);
      }
    }
  }

  async _handleRun() {
    const code = this._generateCode();
    if (!code.trim()) {
      this._showToast(Blockly.Msg['MSG_NO_CODE'] || 'No code to run — add some blocks first!', 'error');
      return;
    }

    // Always open and switch to the console tab without toggling
    this._setPanelState(true, 'console');

    this.toolbar.setRunning(true);
    this.consolePanel.appendSystem(Blockly.Msg['MSG_RUNNING'] || '▶ Running program...');

    try {
      await this.serial.runProgram(code);
    } catch (err) {
      this.consolePanel.appendError(`${Blockly.Msg['MSG_RUN_FAILED'] || 'Run error: '}${err.message}`);
      this._showToast((Blockly.Msg['MSG_RUN_FAILED'] || 'Run error: ') + err.message, 'error');
      this.toolbar.setRunning(false);
      return;
    }

    // runProgram() has returned — the REPL handshake (Ctrl+C / Ctrl+A / Ctrl+B) is
    // complete and all setup prompts have passed. Only now start watching for the
    // '>>> ' prompt that signals the user's program actually finished on its own.
    this._watchForProgramEnd();
  }

  async _handleStop() {
    try {
      this._stopWatchingForProgramEnd();
      const stopped = await this.serial.stopExecution();
      if (stopped) {
        this.consolePanel.appendSystem(Blockly.Msg['MSG_STOPPED'] || '⏹ Program stopped');
      } else {
        const message = this.connectionMode === 'bluetooth'
          ? (Blockly.Msg['MSG_STOP_REBOOTING'] || '⏹ Stop signal sent — board is rebooting, reconnect once it comes back.')
          : (Blockly.Msg['MSG_STOP_FAILED'] || '⚠ Board did not confirm it stopped — try again, or press the reset button on the board.');
        this.consolePanel.appendSystem(message);
      }
      this.toolbar.setRunning(false);
    } catch (err) {
      this.consolePanel.appendError(`Stop error: ${err.message}`);
    }
  }

  async _handleDeploy() {
    const code = this._generateCode();
    if (!code.trim()) {
      this._showToast(Blockly.Msg['MSG_NO_CODE'] || 'No code to run — add some blocks first!', 'error');
      return;
    }

    // Open console so user can see progress
    this._setPanelState(true, 'console');

    const deployBtn = document.getElementById('btn-deploy');
    if (deployBtn) {
      deployBtn.disabled = true;
      deployBtn.classList.add('deploying');
    }

    this.consolePanel.appendSystem(Blockly.Msg['MSG_DEPLOYING'] || '⬇ Saving main.py to board...');

    try {
      await this.serial.uploadFile('main.py', code);
      this.consolePanel.appendSystem(Blockly.Msg['MSG_DEPLOYED'] || '✓ Deployed! Program will run automatically on power-up.');
      this._showToast(Blockly.Msg['MSG_DEPLOYED'] || '✓ Deployed to board!');

      // Deploy only saves main.py — it does not run it, so the board stays
      // idle at the REPL (and reachable over Bluetooth) right after a save.
    } catch (err) {
      this.consolePanel.appendError(`${Blockly.Msg['MSG_DEPLOY_FAILED'] || 'Deploy error: '}${err.message}`);
      this._showToast((Blockly.Msg['MSG_DEPLOY_FAILED'] || 'Deploy error: ') + err.message, 'error');
      this.toolbar.setRunning(false);
    } finally {
      if (deployBtn) {
        deployBtn.classList.remove('deploying');
        deployBtn.disabled = false;
      }
    }
  }

  /**
   * Install a one-shot listener on the serial data stream that resets the
   * running state when MicroPython prints its REPL prompt, which means the
   * program has finished executing on its own.
   */
  _watchForProgramEnd() {
    this._stopWatchingForProgramEnd(); // clear any previous watcher

    // Buffer incoming data; look for the '>>> ' REPL prompt
    this._replBuffer = '';
    this._seenExecutionStart = false;

    // Defensive fallback: enable prompt checking after 1.5 seconds regardless
    this._fallbackTimeout = setTimeout(() => {
      this._seenExecutionStart = true;
    }, 1500);

    this._replEndHandler = (text) => {
      // Check for execution start signatures to clear pre-execution prompts
      if (!this._seenExecutionStart) {
        const lower = text.toLowerCase();
        if (lower.includes('raw repl') || lower.includes('soft reboot') || lower.includes('micropython')) {
          this._seenExecutionStart = true;
          this._replBuffer = ''; // Clear any backlog containing pre-execution prompts
        }
      }

      if (this._seenExecutionStart) {
        this._replBuffer += text;
        // Keep only the last 16 chars to avoid unbounded growth
        if (this._replBuffer.length > 16) {
          this._replBuffer = this._replBuffer.slice(-16);
        }
        if (this._replBuffer.includes('>>> ')) {
          this._stopWatchingForProgramEnd();
          this.toolbar.setRunning(false);
          this.consolePanel.appendSystem(Blockly.Msg['MSG_DONE'] || '✓ Program finished');
        }
      }
    };

    // Chain on top of the existing onData handler
    const existingOnData = this.serial.onData;
    this.serial.onData = (text) => {
      if (existingOnData) existingOnData(text);
      if (this._replEndHandler) this._replEndHandler(text);
    };
  }

  _stopWatchingForProgramEnd() {
    if (this._fallbackTimeout) {
      clearTimeout(this._fallbackTimeout);
      this._fallbackTimeout = null;
    }
    if (!this._replEndHandler) return;
    // Restore the plain data handler
    this.serial.onData = (text) => {
      this.consolePanel.appendData(text, 'received');
    };
    this._replEndHandler = null;
    this._replBuffer = '';
  }

  // ── Live Code Generation ──

  _initLiveCodeGen() {
    this.workspace.addChangeListener((event) => {
      // Only regenerate on meaningful changes
      if (event.isUiEvent) return;
      if (event.type === Blockly.Events.FINISHED_LOADING) return;

      this._disableOrphans();
      this._generateCode();

      // Auto-save to localStorage on change (debounced)
      clearTimeout(this._saveTimeout);
      this._saveTimeout = setTimeout(() => this._autoSave(), 1000);
    });
  }

  _disableOrphans() {
    const validRoots = ['xrp_start', 'procedures_defnoreturn', 'procedures_defreturn'];
    const topBlocks = this.workspace.getTopBlocks();

    for (const block of topBlocks) {
      if (validRoots.includes(block.type)) {
        if (!block.isEnabled()) block.setDisabledReason(false, 'orphan');

        // Ensure all children are enabled
        const descendants = block.getDescendants(false);
        for (const desc of descendants) {
          if (!desc.isEnabled()) desc.setDisabledReason(false, 'orphan');
        }
      } else {
        // If it's not a valid root, disable it and all children
        const descendants = block.getDescendants(false);
        for (const desc of descendants) {
          if (desc.isEnabled()) desc.setDisabledReason(true, 'orphan');
        }
      }
    }
  }

  // ── Save / Load ──

  _autoSave() {
    try {
      const state = Blockly.serialization.workspaces.save(this.workspace);
      localStorage.setItem('xrp_blocks_workspace', JSON.stringify(state));
    } catch (err) {
      console.warn('Auto-save failed:', err);
    }
  }

  _saveWorkspace() {
    const state = Blockly.serialization.workspaces.save(this.workspace);
    const json = JSON.stringify(state, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xrp-blocks-project.json';
    a.click();
    URL.revokeObjectURL(url);
    this._showToast('Project saved!');
  }

  _loadWorkspace() {
    try {
      const saved = localStorage.getItem('xrp_blocks_workspace');
      if (saved) {
        const state = JSON.parse(saved);
        Blockly.serialization.workspaces.load(state, this.workspace);
      }
    } catch (err) {
      console.warn('Failed to load saved workspace:', err);
    }

    // Ensure there is at least one start block
    const topBlocks = this.workspace.getTopBlocks();
    const hasStart = topBlocks.some(b => b.type === 'xrp_start');
    if (!hasStart) {
      const startBlock = this.workspace.newBlock('xrp_start');
      startBlock.initSvg();
      startBlock.render();
      startBlock.moveBy(50, 50);
    }
  }

  _loadFromFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const state = JSON.parse(text);
        Blockly.serialization.workspaces.load(state, this.workspace);
        this._showToast('Project loaded!');
      } catch (err) {
        this._showToast('Failed to load file', 'error');
      }
    };
    input.click();
  }

  // ── Lesson Support ──

  async _openLessonPicker() {
    const lesson = await LessonPickerModal.pick();
    if (!lesson) return;

    const ok = this.lessonManager.load(lesson);
    if (ok) {
      this._showToast(
        (Blockly.Msg['MSG_LESSON_LOADED'] || '📖 Lesson loaded: ') + (lesson.title || 'Untitled')
      );
    } else {
      this._showToast(
        Blockly.Msg['MSG_LESSON_INVALID'] || 'Invalid lesson file — must have a steps array.',
        'error'
      );
    }
  }

  /**
   * Re-inject the Blockly toolbox with a filtered or full definition.
   * @param {Object|null} toolboxFilter - Lesson toolbox filter, or null to restore full.
   */
  _applyFilteredToolbox(toolboxFilter) {
    if (!this.workspace) return;
    const toolbox = getFilteredToolbox(toolboxFilter);
    this.workspace.updateToolbox(toolbox);
  }

  /**
   * Load a lesson template state into the Blockly workspace.
   * Clears the current workspace first, then loads the template.
   * Always ensures an xrp_start block is present afterwards.
   * @param {Object} state - Blockly serialization workspace state
   */
  _loadTemplateWorkspace(state) {
    if (!this.workspace) return;
    try {
      Blockly.serialization.workspaces.load(state, this.workspace);
    } catch (err) {
      console.error('[XRPBlocks] Failed to load lesson template:', err);
    }

    // Guarantee there is always a start block
    const topBlocks = this.workspace.getTopBlocks();
    const hasStart = topBlocks.some(b => b.type === 'xrp_start');
    if (!hasStart) {
      const startBlock = this.workspace.newBlock('xrp_start');
      startBlock.initSvg();
      startBlock.render();
      startBlock.moveBy(50, 50);
    }
  }

  // ── Resize ──

  _initResize() {
    const resizeObserver = new ResizeObserver(() => {
      Blockly.svgResize(this.workspace);
    });
    resizeObserver.observe(document.getElementById('blocklyDiv'));

    // Also handle panel resize drag
    this._initPanelResize();
  }

  _initPanelResize() {
    const panel = document.querySelector('.bottom-panel');
    const handle = document.querySelector('.bottom-panel__resize');
    if (!handle || !panel) return;

    let startY, startHeight;

    handle.addEventListener('mousedown', (e) => {
      startY = e.clientY;
      startHeight = panel.offsetHeight;
      panel.classList.remove('collapsed');

      const onMouseMove = (e) => {
        const delta = startY - e.clientY;
        const newHeight = Math.max(100, Math.min(window.innerHeight * 0.6, startHeight + delta));
        panel.style.height = newHeight + 'px';
      };

      const onMouseUp = () => {
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
        Blockly.svgResize(this.workspace);
      };

      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  // ── Toast Notifications ──

  _showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    if (!toast) return;

    toast.textContent = message;
    toast.className = `toast toast--${type}`;

    // Trigger show
    requestAnimationFrame(() => {
      toast.classList.add('visible');
    });

    clearTimeout(this._toastTimeout);
    this._toastTimeout = setTimeout(() => {
      toast.classList.remove('visible');
    }, 2500);
  }
}

// ── Boot ──
document.addEventListener('DOMContentLoaded', async () => {
  const app = new XRPBlocksApp();
  await app.loadLanguage();
  app.init();
});
