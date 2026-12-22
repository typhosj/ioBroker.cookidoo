/** Languages ioBroker admin supports; answers to the admin page use the system language. */
export const LANGUAGES = ['en', 'de', 'ru', 'pt', 'nl', 'fr', 'it', 'es', 'pl', 'uk', 'zh-cn'] as const;

export type Lang = (typeof LANGUAGES)[number];

/**
 * The admin language for a `system.config` language value; English for anything unknown.
 *
 * @param value `common.language` of `system.config`; untrusted
 */
export function languageOf(value: unknown): Lang {
    return (LANGUAGES as readonly unknown[]).includes(value) ? (value as Lang) : 'en';
}

export const TEXTS = {
    diagWritten: {
        en: 'Saved diagnostics.json in the files of {0} (Admin → Files). Attach it to your report and delete it afterwards.',
        de: 'diagnostics.json in den Dateien von {0} gespeichert (Admin → Dateien). An den Bericht anhängen und danach löschen.',
        ru: 'Файл diagnostics.json сохранён в файлах {0} (Admin → Файлы). Приложите его к отчёту, затем удалите.',
        pt: 'diagnostics.json salvo nos arquivos de {0} (Admin → Arquivos). Anexe-o ao seu relato e depois apague-o.',
        nl: 'diagnostics.json opgeslagen in de bestanden van {0} (Admin → Bestanden). Voeg het toe aan uw melding en verwijder het daarna.',
        fr: 'diagnostics.json enregistré dans les fichiers de {0} (Admin → Fichiers). Joignez-le à votre rapport, puis supprimez-le.',
        it: 'diagnostics.json salvato nei file di {0} (Admin → File). Allegalo alla segnalazione e poi eliminalo.',
        es: 'diagnostics.json guardado en los archivos de {0} (Admin → Archivos). Adjúntelo a su informe y luego elimínelo.',
        pl: 'Zapisano diagnostics.json w plikach {0} (Admin → Pliki). Dołącz go do zgłoszenia, a potem usuń.',
        uk: 'Файл diagnostics.json збережено у файлах {0} (Admin → Файли). Додайте його до звіту, потім видаліть.',
        'zh-cn': '已将 diagnostics.json 保存到 {0} 的文件中（Admin → 文件）。请附在报告中，之后删除。',
    },
    diagFailed: {
        en: 'Diagnostics file not written: {0}',
        de: 'Diagnosedatei nicht geschrieben: {0}',
        ru: 'Файл диагностики не записан: {0}',
        pt: 'Arquivo de diagnóstico não gravado: {0}',
        nl: 'Diagnosebestand niet geschreven: {0}',
        fr: 'Fichier de diagnostic non écrit : {0}',
        it: 'File di diagnostica non scritto: {0}',
        es: 'Archivo de diagnóstico no escrito: {0}',
        pl: 'Nie zapisano pliku diagnostycznego: {0}',
        uk: 'Файл діагностики не записано: {0}',
        'zh-cn': '未写入诊断文件：{0}',
    },
    notConnected: {
        en: 'The adapter is not running or not logged in to Cookidoo.',
        de: 'Der Adapter läuft nicht oder ist nicht bei Cookidoo angemeldet.',
        ru: 'Адаптер не запущен или не вошёл в Cookidoo.',
        pt: 'O adaptador não está em execução ou não está conectado ao Cookidoo.',
        nl: 'De adapter draait niet of is niet aangemeld bij Cookidoo.',
        fr: "L'adaptateur ne fonctionne pas ou n'est pas connecté à Cookidoo.",
        it: "L'adattatore non è in esecuzione o non ha effettuato l'accesso a Cookidoo.",
        es: 'El adaptador no está en marcha o no ha iniciado sesión en Cookidoo.',
        pl: 'Adapter nie działa lub nie jest zalogowany do Cookidoo.',
        uk: 'Адаптер не запущений або не увійшов у Cookidoo.',
        'zh-cn': '适配器未运行或未登录 Cookidoo。',
    },
} as const satisfies Record<string, Record<Lang, string>>;

export type TextKey = keyof typeof TEXTS;

/**
 * A translated text with `{0}`, `{1}` … filled in.
 *
 * @param lang language
 * @param key text key
 * @param args placeholder values
 */
export function text(lang: Lang, key: TextKey, ...args: string[]): string {
    return TEXTS[key][lang].replace(/\{(\d)\}/g, (m, i: string) => args[Number(i)] ?? m);
}
