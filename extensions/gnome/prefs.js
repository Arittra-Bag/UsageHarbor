// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { refreshMinutes } from './settings.js';

export default class UsageHarborPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const settings = this.getSettings();
    const page = new Adw.PreferencesPage();
    const group = new Adw.PreferencesGroup();
    page.add(group);
    window.add(page);

    const path = new Adw.EntryRow({ title: 'CLI path (empty: automatic)' });
    path.set_text(settings.get_string('cli-path'));
    path.connect('changed', () => settings.set_string('cli-path', path.get_text()));
    const resetPath = new Gtk.Button({ label: 'Use default', tooltip_text: 'Use default CLI path', valign: Gtk.Align.CENTER });
    resetPath.connect('clicked', () => { settings.reset('cli-path'); path.set_text(settings.get_string('cli-path')); });
    path.add_suffix(resetPath);
    group.add(path);

    const values = [1, 3, 5, 15];
    const refresh = new Adw.ComboRow({ title: 'Refresh interval', subtitle: 'Default: every 5 minutes', model: Gtk.StringList.new(['Every minute', 'Every 3 minutes', 'Every 5 minutes', 'Every 15 minutes']) });
    refresh.set_selected(values.indexOf(refreshMinutes(settings.get_int('refresh-minutes'))));
    refresh.connect('notify::selected', () => settings.set_int('refresh-minutes', values[refresh.get_selected()]));
    const resetRefresh = new Gtk.Button({ label: 'Use default', tooltip_text: 'Use default refresh interval', valign: Gtk.Align.CENTER });
    resetRefresh.connect('clicked', () => { settings.reset('refresh-minutes'); refresh.set_selected(values.indexOf(5)); });
    refresh.add_suffix(resetRefresh);
    group.add(refresh);
  }
}
