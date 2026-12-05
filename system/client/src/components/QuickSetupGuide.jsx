import React from "react";
import { useI18n } from "../context/LanguageContext.jsx";

/**
 * fix-rcp: Settings → Devices — the short shop setup guide (docs/shop-quick-setup.md /
 * docs/shop-quick-setup.ar.md) as collapsible steps.
 */
const STEPS = [
  [1, ["a", "b", "c", "d", "e"]],
  [2, ["a", "b", "c"]],
  [3, ["a", "b"]],
  [4, ["a"]],
  [5, ["a"]],
  [6, ["a", "b", "c", "d"]],
];
const SHORTCUT = '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --kiosk-printing --kiosk https://<your-domain>/pos';

export default function QuickSetupGuide() {
  const { t } = useI18n();
  return (
    <section className="card hw-section" aria-labelledby="rcp-guide" data-testid="quick-guide">
      <h2 id="rcp-guide">{t("rcp.guide.title")}</h2>
      <p className="hw-note">{t("rcp.guide.intro")}</p>
      <div className="rcp-guide">
        {STEPS.map(([n, items]) => (
          <details key={n} data-testid={`quick-guide-step-${n}`}>
            <summary>{t(`rcp.guide.${n}.title`)}</summary>
            <div>
              <ul>
                {items.map((k) => (
                  <li key={k}>
                    {t(`rcp.guide.${n}.${k}`)}
                    {n === 2 && k === "a" ? (
                      <div><code dir="ltr" data-testid="quick-guide-shortcut">{SHORTCUT}</code></div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </details>
        ))}
      </div>
      <p className="hw-note">{t("rcp.guide.docs")}</p>
    </section>
  );
}
