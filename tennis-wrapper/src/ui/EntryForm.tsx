import {
  type FocusEvent,
  type FormEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ConsentConfig } from "../config.ts";
import {
  APPLIANCE_OPTIONS,
  applyEmailDomain,
  EMAIL_DOMAIN_CHIPS,
  EMPTY_FORM,
  type EntryErrors,
  type EntryField,
  type EntryFormValues,
  FIRST_NAME_MAX,
  suggestEmailDomain,
  validateEntryForm,
  validateField,
} from "../entry.ts";
import { PrivacyModal } from "./PrivacyModal.tsx";

const FIELD_LABELS: Record<EntryField, string> = {
  firstName: "First name",
  email: "Email",
  postcode: "Postcode",
};

const FIELD_IDS: Record<EntryField, string> = {
  firstName: "hk-first-name",
  email: "hk-email",
  postcode: "hk-postcode",
};

/**
 * Keeps the focused field and the Play button above the on-screen keyboard. The keyboard height
 * (from `visualViewport`) becomes bottom padding on the scrolling form, then the Play row is
 * scrolled into view, then the focused field if that pushed it off the top.
 */
function keepClearOfKeyboard(screen: HTMLElement | null, actions: HTMLElement | null) {
  if (!screen) return;
  const vv = typeof window !== "undefined" ? window.visualViewport : null;
  const keyboard = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  screen.style.setProperty("--hk-keyboard", `${Math.round(keyboard)}px`);
  actions?.scrollIntoView?.({ block: "end" });
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && screen.contains(focused)) {
    const top = focused.getBoundingClientRect().top - (vv?.offsetTop ?? 0);
    if (top < 16) focused.scrollIntoView?.({ block: "start" });
  }
}

/**
 * The adult entry form. Its state lives only in this component's memory: it is never written to
 * storage or the URL, and the page reload after each guest clears it.
 */
export function EntryForm(props: {
  consent: ConsentConfig;
  prizeDraw: boolean;
  onSubmit: (values: EntryFormValues) => void;
  onSkip: () => void;
}) {
  const [values, setValues] = useState<EntryFormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<EntryErrors>({});
  const [summary, setSummary] = useState<EntryField[]>([]);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const screenRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const firstNameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const postcodeRef = useRef<HTMLInputElement>(null);
  const refs: Record<EntryField, RefObject<HTMLInputElement | null>> = {
    firstName: firstNameRef,
    email: emailRef,
    postcode: postcodeRef,
  };

  useEffect(() => firstNameRef.current?.focus(), []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => keepClearOfKeyboard(screenRef.current, actionsRef.current);
    vv.addEventListener("resize", onResize);
    return () => vv.removeEventListener("resize", onResize);
  }, []);

  const revealField = (_e: FocusEvent<HTMLInputElement>) => {
    // The keyboard animates in; measure once it has settled.
    setTimeout(() => keepClearOfKeyboard(screenRef.current, actionsRef.current), 350);
  };

  const update = (patch: Partial<EntryFormValues>) => {
    const next = { ...values, ...patch };
    setValues(next);
    // Clear an error as soon as the field becomes valid.
    setErrors((errs) => {
      const out = { ...errs };
      for (const field of Object.keys(errs) as EntryField[]) {
        if (!validateField(field, next)) delete out[field];
      }
      return out;
    });
  };

  const onBlur = (field: EntryField) => {
    const message = validateField(field, values);
    setErrors((errs) => {
      const out = { ...errs };
      if (message) out[field] = message;
      else delete out[field];
      return out;
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validateEntryForm(values);
    const invalid = (Object.keys(FIELD_LABELS) as EntryField[]).filter((f) => found[f]);
    setErrors(found);
    setSummary(invalid);
    const first = invalid[0];
    if (first) {
      refs[first].current?.focus();
      return;
    }
    if (submitting) return;
    setSubmitting(true);
    props.onSubmit(values);
  };

  const closePrivacy = useCallback(() => setPrivacyOpen(false), []);

  const describedBy = (field: EntryField, extra?: string) =>
    [errors[field] ? `${FIELD_IDS[field]}-error` : null, extra].filter(Boolean).join(" ") ||
    undefined;

  const openSummary = summary.filter((field) => errors[field]);
  const suggestion = suggestEmailDomain(values.email);
  const keepRule = props.prizeDraw
    ? "We keep your details only if you tick at least one box above."
    : "We keep your details only if you tick the box above.";

  return (
    <div className="hk-form-screen" ref={screenRef}>
      <form className="hk-form" noValidate onSubmit={submit} aria-labelledby="hk-form-title">
        <h1 id="hk-form-title">Your details</h1>
        <div className="hk-fields">
          <div className="hk-field">
            <label htmlFor={FIELD_IDS.firstName}>First name</label>
            <input
              ref={firstNameRef}
              id={FIELD_IDS.firstName}
              className="hk-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="words"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              maxLength={FIRST_NAME_MAX}
              value={values.firstName}
              aria-invalid={errors.firstName ? true : undefined}
              aria-describedby={describedBy("firstName")}
              onChange={(e) => update({ firstName: e.target.value })}
              onBlur={() => onBlur("firstName")}
              onFocus={revealField}
            />
            {errors.firstName ? (
              <p id={`${FIELD_IDS.firstName}-error`} className="hk-error">
                {errors.firstName}
              </p>
            ) : null}
          </div>

          <div className="hk-field">
            <label htmlFor={FIELD_IDS.email}>Email</label>
            <input
              ref={emailRef}
              id={FIELD_IDS.email}
              className="hk-input"
              type="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              maxLength={254}
              value={values.email}
              aria-invalid={errors.email ? true : undefined}
              aria-describedby={describedBy("email", suggestion ? "hk-email-hint" : undefined)}
              onChange={(e) => update({ email: e.target.value })}
              onBlur={() => onBlur("email")}
              onFocus={revealField}
            />
            {errors.email ? (
              <p id={`${FIELD_IDS.email}-error`} className="hk-error">
                {errors.email}
              </p>
            ) : null}
            {suggestion ? (
              <p id="hk-email-hint">
                Did you mean{" "}
                <button
                  type="button"
                  className="hk-link-btn"
                  onClick={() => update({ email: applyEmailDomain(values.email, suggestion) })}
                >
                  {suggestion}
                </button>
                ?
              </p>
            ) : null}
          </div>

          <div className="hk-field hk-field-wide">
            <div className="hk-chips">
              {EMAIL_DOMAIN_CHIPS.map((domain) => (
                <button
                  key={domain}
                  type="button"
                  className="hk-chip"
                  aria-label={`Add @${domain} to your email`}
                  onClick={() => {
                    update({ email: applyEmailDomain(values.email, domain) });
                    emailRef.current?.focus();
                  }}
                >
                  @{domain}
                </button>
              ))}
            </div>
          </div>

          <div className="hk-field">
            <label htmlFor={FIELD_IDS.postcode}>
              Postcode <span className="hk-optional">(optional)</span>
            </label>
            <input
              ref={postcodeRef}
              id={FIELD_IDS.postcode}
              className="hk-input"
              type="text"
              inputMode="numeric"
              pattern="\d{4}"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="done"
              maxLength={4}
              disabled={values.overseas}
              value={values.overseas ? "" : values.postcode}
              aria-invalid={errors.postcode ? true : undefined}
              aria-describedby={describedBy("postcode")}
              onChange={(e) => update({ postcode: e.target.value.replace(/\D/g, "") })}
              onBlur={() => onBlur("postcode")}
              onFocus={revealField}
            />
            {errors.postcode ? (
              <p id={`${FIELD_IDS.postcode}-error`} className="hk-error">
                {errors.postcode}
              </p>
            ) : null}
          </div>

          <div className="hk-field" style={{ justifyContent: "flex-end" }}>
            <button
              type="button"
              className="hk-chip"
              aria-pressed={values.overseas}
              onClick={() => update({ overseas: !values.overseas, postcode: "" })}
            >
              I'm visiting from overseas
            </button>
          </div>

          <fieldset className="hk-fieldset hk-field-wide">
            <legend className="hk-legend">
              Which Haier appliance interests you? <span className="hk-optional">(optional)</span>
            </legend>
            <div className="hk-chips">
              {APPLIANCE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="hk-chip"
                  aria-pressed={values.appliance === option.value}
                  onClick={() =>
                    update({ appliance: values.appliance === option.value ? null : option.value })
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="hk-fieldset hk-field-wide">
            <label className="hk-check">
              <input
                type="checkbox"
                checked={values.marketingOptIn}
                onChange={(e) => update({ marketingOptIn: e.target.checked })}
              />
              <span>{props.consent.marketingLabel}</span>
            </label>
            {props.prizeDraw ? (
              <label className="hk-check">
                <input
                  type="checkbox"
                  checked={values.prizeDrawEntry}
                  onChange={(e) => update({ prizeDrawEntry: e.target.checked })}
                />
                <span>
                  {props.consent.prizeDrawLabel ??
                    "Enter me in the prize draw. I accept the entry terms."}
                </span>
              </label>
            ) : null}
          </div>
        </div>

        <div className="hk-summary" aria-live="polite">
          {openSummary.length > 0 ? (
            <>
              <strong>
                Please check {openSummary.length === 1 ? "this field" : "these fields"}:
              </strong>
              <ul>
                {openSummary.map((field) => (
                  <li key={field}>
                    {FIELD_LABELS[field]}: {errors[field]}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>

        <p className="hk-notice">
          {props.consent.notice} {keepRule}{" "}
          <button type="button" className="hk-link-btn" onClick={() => setPrivacyOpen(true)}>
            Privacy &amp; terms
          </button>
        </p>

        <div className="hk-actions" ref={actionsRef}>
          <button
            type="button"
            className="hk-btn hk-btn-secondary"
            disabled={submitting}
            onClick={props.onSkip}
          >
            Skip and play
          </button>
          <button type="submit" className="hk-btn" disabled={submitting}>
            Play
          </button>
        </div>
      </form>
      {privacyOpen ? <PrivacyModal consent={props.consent} onClose={closePrivacy} /> : null}
    </div>
  );
}
