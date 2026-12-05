// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { formatLimits, parseLimits } from './format.js';

export default class UsageHarborExtension extends Extension {
  enable() {
    this.indicator = new PanelMenu.Button(0, 'Usage Harbor');
    this.label = new St.Label({ text: 'Usage: loading', y_align: 2 });
    this.indicator.add_child(this.label);
    Main.panel.addToStatusArea(this.uuid, this.indicator);
    this.refresh();
    this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 300, () => {
      this.refresh();
      return GLib.SOURCE_CONTINUE;
    });
  }

  refresh() {
    if (this.process) return;
    try {
      this.process = Gio.Subprocess.new(['usage-harbor', 'limits', '--json'], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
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
          this.show({ panel: 'Usage: unavailable', lines: ['Could not read limits from the CLI'] });
        }
      });
    } catch (_) {
      this.process = null;
      this.show({ panel: 'Usage: unavailable', lines: ['Could not run usage-harbor'] });
    }
  }

  show(result) {
    this.label.set_text(result.panel);
    this.indicator.menu.removeAll();
    for (const line of result.lines) this.indicator.menu.addMenuItem(new PopupMenu.PopupMenuItem(line, { reactive: false }));
  }

  disable() {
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
