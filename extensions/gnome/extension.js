// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { formatLimits, parseLimits } from './format.js';
import { findCli, refreshMinutes } from './settings.js';

export default class UsageHarborExtension extends Extension {
  enable() {
    this.indicator = new PanelMenu.Button(0, 'Usage Harbor');
    this.label = new St.Label({ text: 'Usage: loading', y_align: 2 });
    this.indicator.add_child(this.label);
    Main.panel.addToStatusArea(this.uuid, this.indicator);
    this.settings = this.getSettings();
    this.settingsChanged = this.settings.connect('changed', () => {
      this.startTimer();
      this.refresh();
    });
    this.startTimer();
    this.readNpmPrefix();
    this.refresh();
  }

  startTimer() {
    if (this.timer) GLib.source_remove(this.timer);
    this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, refreshMinutes(this.settings.get_int('refresh-minutes')) * 60, () => {
      this.refresh();
      return GLib.SOURCE_CONTINUE;
    });
  }

  readNpmPrefix() {
    this.npmPrefix = '';
    const npm = GLib.find_program_in_path('npm');
    if (!npm) return;
    try {
      const process = Gio.Subprocess.new([npm, 'config', 'get', 'prefix'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
      this.npmProcess = process;
      this.npmDeadline = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
        this.npmDeadline = null;
        this.npmProcess = null;
        process.force_exit();
        this.refresh();
        return GLib.SOURCE_REMOVE;
      });
      process.communicate_utf8_async(null, null, (child, result) => {
        if (this.npmProcess !== process) return;
        this.npmProcess = null;
        if (this.npmDeadline) GLib.source_remove(this.npmDeadline);
        this.npmDeadline = null;
        try {
          const [, stdout] = child.communicate_utf8_finish(result);
          if (child.get_successful() && stdout.trim().startsWith('/')) this.npmPrefix = stdout.trim();
        } catch (_) {
          // An unreadable npm result falls back to the remaining search paths.
          this.npmPrefix = '';
        }
        this.refresh();
      });
    } catch (_) {
      // An unavailable npm process does not prevent the remaining search.
      this.npmPrefix = '';
    }
  }

  refresh() {
    if (this.npmProcess) return;
    if (this.process) { this.refreshPending = true; return; }
    this.refreshPending = false;
    try {
      const cli = findCli({ override: this.settings.get_string('cli-path'), path: GLib.getenv('PATH') || '', home: GLib.get_home_dir(), prefix: this.npmPrefix, scoop: GLib.getenv('SCOOP') || '', executable: file => GLib.file_test(file, GLib.FileTest.IS_REGULAR) && GLib.file_test(file, GLib.FileTest.IS_EXECUTABLE) });
      if (!cli) throw new Error('CLI not found');
      this.process = Gio.Subprocess.new([cli, 'limits', '--json'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
      const process = this.process;
      this.deadline = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
        this.deadline = null;
        process.force_exit();
        return GLib.SOURCE_REMOVE;
      });
      process.communicate_utf8_async(null, null, (child, result) => {
        if (this.process !== process) return;
        this.process = null;
        if (this.deadline) GLib.source_remove(this.deadline);
        this.deadline = null;
        try {
          const [, stdout] = child.communicate_utf8_finish(result);
          if (!child.get_successful()) throw new Error('CLI failed');
          this.show(formatLimits(parseLimits(stdout)));
        } catch (_) {
          // Do not leave an old reading visible after a failed refresh.
          this.show({ panel: 'Usage: unavailable', lines: ['Could not read limits from the CLI'] });
        }
        if (this.refreshPending) this.refresh();
      });
    } catch (_) {
      // Show an unavailable state when the CLI cannot be started.
      this.process = null;
      this.show({ panel: 'Usage: unavailable', lines: ['Could not run usage-harbor. Set its path in extension preferences.'] });
    }
  }

  show(result) {
    this.label.set_text(result.panel);
    this.indicator.menu.removeAll();
    for (const line of result.lines) this.indicator.menu.addMenuItem(new PopupMenu.PopupMenuItem(line, { reactive: false }));
  }

  disable() {
    this.settings.disconnect(this.settingsChanged);
    this.settings = null;
    if (this.npmDeadline) GLib.source_remove(this.npmDeadline);
    this.npmDeadline = null;
    if (this.npmProcess) this.npmProcess.force_exit();
    this.npmProcess = null;
    if (this.timer) GLib.source_remove(this.timer);
    this.timer = null;
    if (this.deadline) GLib.source_remove(this.deadline);
    this.deadline = null;
    if (this.process) this.process.force_exit();
    this.process = null;
    this.indicator.destroy();
    this.indicator = null;
  }
}
