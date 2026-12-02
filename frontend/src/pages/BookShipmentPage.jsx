import { useState, useEffect, useRef } from "react";
import { useParams, useSearchParams, useNavigate, useLocation, Link } from "react-router-dom";
import toast from "react-hot-toast";
import { FiArrowLeft, FiCheckCircle, FiDownload, FiGlobe, FiMinus, FiPlus } from "react-icons/fi";
import { getService } from "../api/services";
import { createShipment, createGuestShipment, validateOfferCode, getPostalLookup } from "../api/shipments";
import { useAuth } from "../context/AuthContext";
import { formatMoney } from "../utils/money";
import { bookingPath, slugify, tierSlug, subServiceSlug } from "../utils/bookingUrl";
import usePageMeta from "../utils/pageMeta";
import { downloadShipmentSummary } from "../utils/shipmentSummary";

const money = (n, currencyCode) => formatMoney(n, currencyCode);

const DIRECTIONS = {
  US_TO_IN: {
    label: "United States → India",
    currencyCode: "USD",
    from: { name: "United States", shortName: "USA", phoneCode: "1", postalLabel: "ZIP Code", postalPlaceholder: "94105", postalPattern: /^\d{5}(?:-\d{4})?$/, phonePattern: /^[2-9]\d{2}[2-9]\d{6}$/ },
    to: { name: "India", shortName: "India", phoneCode: "91", postalLabel: "Postal Code", postalPlaceholder: "500072", postalPattern: /^\d{6}$/, phonePattern: /^[6-9]\d{9}$/ },
  },
  IN_TO_US: {
    label: "India → United States",
    currencyCode: "INR",
    from: { name: "India", shortName: "India", phoneCode: "91", postalLabel: "Postal Code", postalPlaceholder: "500072", postalPattern: /^\d{6}$/, phonePattern: /^[6-9]\d{9}$/ },
    to: { name: "United States", shortName: "USA", phoneCode: "1", postalLabel: "ZIP Code", postalPlaceholder: "94105", postalPattern: /^\d{5}(?:-\d{4})?$/, phonePattern: /^[2-9]\d{2}[2-9]\d{6}$/ },
  },
};
const US_TOLL_FREE_CODES = new Set(["800", "833", "844", "855", "866", "877", "888"]);

const emptyParty = () => ({
  name: "", phone: "", postalCode: "", street: "", city: "", province: "",
});

// Some services are priced as "weight x carrier": every weight option carries the same
// carriers (FedEx / DHL / UPS) as its sub-services. Returns those carrier names, or []
// when the service is not laid out that way.
function getCarrierNames(service) {
  const tiers = (service?.pricing_tiers || []).filter((t) => (t.sub_services || []).length > 0);
  if (tiers.length < 2) return [];
  const names = [];
  tiers.forEach((t) => t.sub_services.forEach((item) => {
    if (!names.includes(item.name)) names.push(item.name);
  }));
  // Treat as "weight x carrier" only when every option is one of a few carriers (not a per-option list)
  return names.length <= 6 && tiers.every((t) => t.sub_services.length <= names.length) &&
    tiers.some((t) => t.sub_services.length === names.length) ? names : [];
}

// "21-44 kg (per kg)" -> "21-44 kg"
const weightLabel = (tierName) => String(tierName || "").replace(/\s*\(per kg\)\s*$/i, "");

function formatAddress(p, country) {
  return [p.street, p.city, [p.province, p.postalCode].filter(Boolean).join(" "), country.name]
    .filter(Boolean).join(", ");
}

// "Envelope — up to 20 sheets" -> { title, sub }
function splitOption(o) {
  const [title, ...rest] = String(o).split(/\s+[—–-]\s+/);
  const sub = rest.join(" — "); return { title, sub: sub.charAt(0).toUpperCase() + sub.slice(1) };
}

function validateParty(p, who, country) {
  const e = {};
  if (!p.name.trim()) e.name = `Enter the ${who}'s name.`;
  const phoneDigits = p.phone.replace(/\D/g, "");
  if (/[^\d\s()+.-]/.test(p.phone)) {
    e.phone = "Use digits only - no letters or symbols.";
  } else if (
    p.phone.trim().startsWith("+") ||
    (phoneDigits.length > 10 && phoneDigits.startsWith(country.phoneCode))
  ) {
    e.phone = `Remove the +${country.phoneCode} country code - it is already added. Enter only the 10-digit number.`;
  } else if (!country.phonePattern.test(phoneDigits)) {
    e.phone = country.name === "India"
      ? "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8, or 9."
      : "Enter a valid 10-digit U.S. phone number.";
  } else if (country.name === "United States" && US_TOLL_FREE_CODES.has(phoneDigits.slice(0, 3))) {
    e.phone = "Toll-free numbers cannot be used as shipment contacts.";
  }
  if (!p.postalCode.trim()) {
    e.postalCode = `${country.postalLabel} is required.`;
  } else if (!country.postalPattern.test(p.postalCode.trim())) {
    e.postalCode = country.name === "India"
      ? "Enter a valid 6-digit postal code."
      : "Enter a valid ZIP code (5 digits or ZIP+4).";
  }
  if (!p.street.trim()) e.street = who === "sender" ? "Enter the pickup address." : "Enter the delivery address.";
  if (!p.city.trim()) e.city = "Enter the city.";
  if (!p.province.trim()) e.province = "Enter the province or state.";
  return e;
}

// If someone types the country code into the phone box (the +1 / +91 prefix is
// already shown beside it), drop it so "+91 99597 85999" becomes "9959785999".
function stripCountryCode(raw, code) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 + code.length && digits.startsWith(code)) {
    return digits.slice(code.length);
  }
  return raw;
}

// Compare place names loosely: ignore case, punctuation and India Post office
// codes such as "H.O" / "S.O" ("Secunderabad H.O" is the same place as "Secunderabad").
const normLocation = (value) =>
  String(value || "").toLowerCase()
    .replace(/\s+(?:h\s*\.?\s*o|s\s*\.?\s*o|b\s*\.?\s*o|g\s*\.?\s*p\s*\.?\s*o)\s*\.?$/, "")
    .replace(/[^a-z0-9]/g, "");
const sameLocation = (a, b) => normLocation(a) !== "" && normLocation(a) === normLocation(b);

function Err({ show, msg }) {
  if (!show || !msg) return null;
  return <p className="text-xs font-medium text-red-600 mt-1">{msg}</p>;
}

function PartyCard({
  letter, title, subtitle, who, value, onChange, errors, showErrors, country, compact = false,
}) {
  const [touched, setTouched] = useState({});
  const [lookup, setLookup] = useState({ status: "idle", cities: [], state: "", stateAbbr: "" });
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Once a complete ZIP / postal code is entered, look up its city and state and
  // fill them in. People can still edit the fields, or pick another suggestion.
  useEffect(() => {
    const code = (value.postalCode || "").trim();
    if (!country.postalPattern.test(code)) {
      setLookup({ status: "idle", cities: [], state: "", stateAbbr: "" });
      return undefined;
    }
    let cancelled = false;
    setLookup((current) => ({ ...current, status: "loading" }));
    const timer = setTimeout(() => {
      getPostalLookup(country.name, code)
        .then((response) => {
          if (cancelled) return;
          const { found, cities = [], state = "", state_abbr: stateAbbr = "" } = response.data || {};
          if (!found) {
            setLookup({ status: "notfound", cities: [], state: "", stateAbbr: "" });
            return;
          }
          const current = valueRef.current;
          if (cities.length && !cities.some((city) => sameLocation(city, current.city))) {
            onChangeRef.current("city", cities[0]);
          }
          if (state && !sameLocation(state, current.province) && !sameLocation(stateAbbr, current.province)) {
            onChangeRef.current("province", state);
          }
          setLookup({ status: "found", cities, state, stateAbbr });
        })
        .catch(() => {
          // Lookup service unavailable: leave the fields for manual entry.
          if (!cancelled) setLookup({ status: "error", cities: [], state: "", stateAbbr: "" });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value.postalCode, country.name]);

  const set = (key) => (event) => {
    let next = event.target.value;
    if (key === "phone") next = stripCountryCode(next, country.phoneCode);
    // Pasted postal codes often carry stray symbols or spaces (for example a
    // bullet copied from a search result), so keep only digits and hyphens.
    if (key === "postalCode") next = next.replace(/[^\d-]/g, "");
    onChange(key, next);
  };
  const blur = (k) => () => setTouched((t) => ({ ...t, [k]: true }));
  // Warn (before submitting) when the typed city or state does not belong to the code.
  const stateWarning = lookup.status === "found" && lookup.state && value.province.trim() &&
    !sameLocation(lookup.state, value.province) && !sameLocation(lookup.stateAbbr, value.province);
  const cityWarning = lookup.status === "found" && lookup.cities.length > 0 && value.city.trim() &&
    !lookup.cities.some((city) => sameLocation(city, value.city));
  const show = (k) => (showErrors || touched[k]) && errors[k];
  const cls = (k) => `input ${show(k) ? "border-red-400" : ""}`;

  return (
    <div className={`card ${compact ? "p-3" : ""}`}>
      <div className={`flex items-center gap-2 ${compact ? "mb-2" : "mb-4"}`}>
        <span className={`w-7 h-7 rounded-full flex items-center justify-center text-white text-xs font-bold
                          ${letter === "A" ? "bg-gray-900" : "bg-brand-600"}`}>
          {letter}
        </span>
        <div>
          <p className="font-semibold text-gray-900 text-sm leading-tight">{title}</p>
          <p className="text-xs text-gray-400 leading-tight">{subtitle}</p>
        </div>
        <span className="ml-auto rounded-full bg-gray-100 px-2.5 py-1 text-xs font-semibold text-gray-600">
          {country.shortName}
        </span>
      </div>

      <div className={compact ? "space-y-2" : "space-y-3"}>
        <div className={compact ? "grid grid-cols-2 gap-2" : ""}>
          <div>
          <label className="label">Full name *</label>
          <input id={`${who}-name`} name={`${who}_name`}
            autoComplete={`section-${who} name`} className={cls("name")}
            placeholder={who === "sender" ? "Sender name" : "Recipient name"}
            value={value.name} onChange={set("name")} onBlur={blur("name")} />
          <Err show={show("name")} msg={errors.name} />
          </div>

          <div>
          <label className="label">Phone *</label>
          <div className="grid grid-cols-[72px_1fr] gap-2">
            <span className="input flex items-center justify-center text-gray-500">+{country.phoneCode}</span>
            <input id={`${who}-phone`} name={`${who}_phone`}
              autoComplete={`section-${who} tel`} className={cls("phone")}
              placeholder={country.name === "India" ? "10-digit mobile number" : "10-digit U.S. number"}
              inputMode="tel"
              value={value.phone} onChange={set("phone")} onBlur={blur("phone")} />
          </div>
          <Err show={show("phone")} msg={errors.phone} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">Country</label>
            <div className="input bg-gray-50 text-gray-600">{country.name}</div>
          </div>
          <div>
            <label className="label">{country.postalLabel} *</label>
            <input id={`${who}-postalCode`} name={`${who}_postalCode`}
              autoComplete={`section-${who} shipping postal-code`}
              className={cls("postalCode")} placeholder={country.postalPlaceholder}
              inputMode={country.name === "India" ? "numeric" : "text"}
              value={value.postalCode} onChange={set("postalCode")} onBlur={blur("postalCode")} />
            <Err show={show("postalCode")} msg={errors.postalCode} />
            {lookup.status === "loading" && (
              <p className="mt-1 text-xs text-gray-400">Looking up city and state…</p>
            )}
            {lookup.status === "notfound" && (
              <p className="mt-1 text-xs font-medium text-amber-700">
                We could not find this {country.postalLabel}. Please check it.
              </p>
            )}
          </div>
        </div>

        <div>
          <label className="label">Street address *</label>
          <input id={`${who}-street`} name={`${who}_street`}
            autoComplete={`section-${who} shipping address-line1`}
            className={cls("street")} placeholder="Building, street, unit"
            value={value.street} onChange={set("street")} onBlur={blur("street")} />
          <Err show={show("street")} msg={errors.street} />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">City *</label>
            <input id={`${who}-city`} name={`${who}_city`}
              autoComplete={`section-${who} shipping address-level2`}
              className={cls("city")} placeholder="City"
              value={value.city} onChange={set("city")} onBlur={blur("city")} />
            <Err show={show("city")} msg={errors.city} />
            {cityWarning && (
              <p role="alert" className="mt-1 text-xs font-medium text-amber-700">
                This city does not match {value.postalCode}. Suggested: {lookup.cities.slice(0, 3).join(", ")}.
              </p>
            )}
            {lookup.cities.length > 1 && (
              <div className="mt-1 flex flex-wrap gap-1" aria-label="Suggested cities">
                {lookup.cities.slice(0, 6).map((city) => (
                  <button key={city} type="button" onClick={() => onChange("city", city)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      sameLocation(city, value.city)
                        ? "border-brand-500 bg-brand-50 text-brand-800"
                        : "border-gray-200 text-gray-600 hover:bg-gray-100"
                    }`}>
                    {city}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div>
            <label className="label">Province / state *</label>
            <input id={`${who}-province`} name={`${who}_province`}
              autoComplete={`section-${who} shipping address-level1`}
              className={cls("province")} placeholder="Province or state"
              value={value.province} onChange={set("province")} onBlur={blur("province")} />
            <Err show={show("province")} msg={errors.province} />
            {stateWarning && (
              <p role="alert" className="mt-1 text-xs font-medium text-amber-700">
                {value.postalCode} is in {lookup.state}.{" "}
                <button type="button" onClick={() => onChange("province", lookup.state)}
                  className="font-bold underline underline-offset-2">
                  Use {lookup.state}
                </button>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function DynamicField({ field, value, onChange, error, showError }) {
  const id = `field_${field.field_key}`;
  const opts = field.options || [];

  if (field.field_type === "checkbox") {
    return (
      <label htmlFor={id} className="flex items-center gap-2 text-sm text-gray-800">
        <input id={id} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
        {field.label}
      </label>
    );
  }

  // Radio cards: title + subtitle, split from "Title — subtitle" options
  if (field.field_type === "select" && opts.length > 0 && opts.length <= 4) {
    return (
      <div>
        <label className="label">{field.label}</label>
        <div className={`grid gap-2 ${opts.length === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
          {opts.map((o) => {
            const { title, sub } = splitOption(o);
            const active = value === o;
            return (
              <button key={o} type="button" onClick={() => onChange(o)}
                className={`flex items-start gap-2 text-left rounded-xl border-2 p-2.5 text-[13px] transition-colors min-w-0
                           ${active ? "border-brand-500 bg-brand-50" : "border-gray-200 hover:border-gray-300"}`}>
                <span className={`mt-0.5 w-4 h-4 shrink-0 rounded-full border-2 flex items-center justify-center
                                  ${active ? "border-brand-500" : "border-gray-300"}`}>
                  {active && <span className="w-2 h-2 rounded-full bg-brand-500" />}
                </span>
                <span className="min-w-0">
                  <span className="font-semibold text-gray-900 block leading-tight">{title}</span>
                  {sub && <span className="text-xs text-gray-500 block leading-tight mt-0.5">{sub}</span>}
                </span>
              </button>
            );
          })}
        </div>
        <Err show={showError} msg={error} />
      </div>
    );
  }

  return (
    <div>
      <label htmlFor={id} className="label">{field.label} *</label>
      {field.field_type === "textarea" ? (
        <textarea id={id} className={`input ${showError && error ? "border-red-400" : ""}`} rows={3} value={value ?? ""}
          onChange={(e) => onChange(e.target.value)} />
      ) : field.field_type === "select" ? (
        <select id={id} className={`input ${showError && error ? "border-red-400" : ""}`}
          value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select…</option>
          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : field.field_type === "file" ? (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
          File attachments aren't supported yet.
        </p>
      ) : (
        <input id={id} className={`input ${showError && error ? "border-red-400" : ""}`}
          type={field.field_type === "number" ? "number" : field.field_type === "date" ? "date" : "text"}
          value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
      )}
      <Err show={showError} msg={error} />
      {field.field_type === "date" && (
        <p className="text-xs text-gray-400 mt-1">Final availability is confirmed next.</p>
      )}
    </div>
  );
}

// Applies the ?offer=CODE from an offer link once a price is selected (runs once).
function AutoApplyOffer({ code, ready, apply }) {
  const done = useRef(false);
  useEffect(() => {
    if (code && ready && !done.current) {
      done.current = true;
      apply();
    }
  }, [code, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export default function BookShipmentPage() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  // New URLs: /book/<direction>/<service>/<option>/<sub-service>. Old URLs: /services/<service>/book
  const segments = (params["*"] || "").split("/").filter(Boolean);
  const slug = params.slug || segments[1];
  const tierParam = params.slug ? null : segments[2];
  const subParam = params.slug ? null : segments[3];
  const urlSubSlug = useRef(subParam);
  const [searchParams] = useSearchParams();
  const { customer } = useAuth();

  const [service, setService] = useState(null);
  usePageMeta(
    service ? `${service.name}: ${service.route_direction === "IN_TO_US" ? "India to USA" : "USA to India"} | DeliveryHub` : "Book a shipment | DeliveryHub",
    service
      ? `Book ${service.name} from ${service.route_direction === "IN_TO_US" ? "India to the USA" : "the USA to India"} with DeliveryHub. ${service.tagline || "Choose your weight and carrier and see the price straight away."}`
      : "Book a shipment between the USA and India with DeliveryHub."
  );
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [sender, setSender] = useState(emptyParty());
  const [receiver, setReceiver] = useState(emptyParty());
  const [fieldValues, setFieldValues] = useState({});
  const [offerCodeInput, setOfferCodeInput] = useState((searchParams.get("offer") || "").trim().toUpperCase());
  const [appliedOffer, setAppliedOffer] = useState(null);
  const [validatingOffer, setValidatingOffer] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [booked, setBooked] = useState(null);

  const [requestedTierId] = useState(() => Number(searchParams.get("tier")));
  const [selectedTierId, setSelectedTierId] = useState(null);
  const [selectedSubserviceId, setSelectedSubserviceId] = useState(null);
  const [selectedCarrier, setSelectedCarrier] = useState("");
  const [quantity, setQuantity] = useState(Math.max(1, parseInt(searchParams.get("qty"), 10) || 1));
  const direction = service?.route_direction || "US_TO_IN";
  const route = DIRECTIONS[direction];

  useEffect(() => {
    setService(null);
    setNotFound(false);
    setLoadError("");
    getService(slug)
      .then((res) => {
        const svc = res.data.service;
        setService(svc);
        const tiers = svc.pricing_tiers || [];
        const carrierLayout = getCarrierNames(svc).length > 0;
        const urlTier = tierParam ? tiers.find((t) => tierSlug(t) === tierParam) : null;
        const urlCarrier = carrierLayout && subParam
          ? getCarrierNames(svc).find((name) => slugify(name) === subParam) || ""
          : "";
        setSelectedCarrier(urlCarrier);
        setSelectedTierId((current) => (
          tiers.some((t) => t.id === current)
            ? current
            : urlTier
              ? urlTier.id
            : tiers.some((t) => t.id === requestedTierId)
              ? requestedTierId
              : carrierLayout ? null : tiers[0]?.id ?? null
        ));
        const initial = {};
        (svc.fields || []).forEach((f) => {
          if (f.field_type === "checkbox") initial[f.field_key] = false;
          // preselect first option for radio-card selects
          if (f.field_type === "select" && (f.options || []).length > 0 && f.options.length <= 4) {
            initial[f.field_key] = f.options[0];
          }
        });
        setFieldValues(initial);
      })
      .catch((error) => {
        if (error.response?.status === 404) {
          setNotFound(true);
          return;
        }
        setLoadError(
          error.response?.data?.error ||
          "Could not load this service. Please try again shortly."
        );
      });
  }, [slug, requestedTierId]);

  useEffect(() => {
    const subservices = service?.pricing_tiers
      ?.find((pricingTier) => pricingTier.id === selectedTierId)?.sub_services || [];
    const carrierLayout = getCarrierNames(service).length > 0;
    setSelectedSubserviceId((current) => {
      if (carrierLayout) {
        // weight x carrier: the carrier picks the sub-service, no default
        return subservices.find((item) => item.name === selectedCarrier)?.id ?? null;
      }
      if (subservices.length > 0 && urlSubSlug.current) {
        const wanted = subservices.find((item) => subServiceSlug(item) === urlSubSlug.current);
        urlSubSlug.current = null;
        if (wanted) return wanted.id;
      }
      return subservices.some((subservice) => subservice.id === current)
        ? current
        : subservices[0]?.id ?? null;
    });
  }, [service, selectedTierId, selectedCarrier]);

  // Options priced per kg (heavy slabs) carry a minimum and maximum quantity.
  useEffect(() => {
    const picked = service?.pricing_tiers?.find((pricingTier) => pricingTier.id === selectedTierId);
    if (picked?.min_quantity != null) {
      setQuantity((current) => (
        current >= picked.min_quantity && current <= (picked.max_quantity ?? Infinity)
          ? current
          : picked.min_quantity
      ));
    }
  }, [service, selectedTierId]);

  useEffect(() => {
    if (!customer) return;
    const phone = customer.phone && !customer.phone.startsWith("guest-")
      ? customer.phone.replace(/\D/g, "").replace(/^(?:1|91)(?=\d{10}$)/, "")
      : "";
    setSender((prev) => ({ ...prev, name: prev.name || customer.name || "", phone: prev.phone || phone }));
  }, [customer]);

  // Keep the address bar in step with the choices: route, service, option, sub-service.
  useEffect(() => {
    if (!service) return;
    const picked = service.pricing_tiers?.find((t) => t.id === selectedTierId);
    const sub = picked?.sub_services?.find((item) => item.id === selectedSubserviceId);
    const path = bookingPath(service, picked, sub);
    const query = new URLSearchParams(location.search);
    query.delete("tier");
    const search = query.toString() ? `?${query.toString()}` : "";
    if (location.pathname !== path || location.search !== search) {
      navigate(`${path}${search}`, { replace: true });
    }
  }, [service, selectedTierId, selectedSubserviceId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (notFound) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Service not found</h1>
        <Link to="/services" className="text-brand-600 hover:underline">Back to services</Link>
      </div>
    );
  }

  if (!service) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        {loadError ? (
          <>
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Service temporarily unavailable</h1>
            <p role="alert" className="text-sm text-red-600">{loadError}</p>
            <Link to="/services" className="inline-block mt-4 text-brand-600 hover:underline">
              Back to services
            </Link>
          </>
        ) : (
          <p className="text-gray-400">Loading…</p>
        )}
      </div>
    );
  }

  const tiers = service.pricing_tiers || [];
  const tier = tiers.find((t) => t.id === selectedTierId);
  const subservices = tier?.sub_services || [];
  const subservice = subservices.find((item) => item.id === selectedSubserviceId);

  if (tiers.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h1 className="text-xl font-bold text-gray-900 mb-2">This service is not ready for booking</h1>
        <Link to={`/services?direction=${service.route_direction}`} className="text-brand-600 hover:underline">
          Back to services
        </Link>
      </div>
    );
  }

  const carriers = getCarrierNames(service);
  const carrierLayout = carriers.length > 0;
  const weightTiers = carrierLayout
    ? tiers.filter((t) => (t.sub_services || []).some(
        (x) => !selectedCarrier || x.name === selectedCarrier
      ))
    : tiers;
  const limitedQty = tier?.max_quantity != null;
  const usesQuantity = limitedQty || Boolean(service.enable_quantity);
  const effectiveQty = usesQuantity ? quantity : 1;
  const currencyCode = route.currencyCode;
  const priceKey = currencyCode === "INR" ? "price_inr" : "price";
  const selectedPrice = subservices.length > 0
    ? subservice?.[priceKey]
    : tier?.[priceKey];
  const unitPrice = selectedPrice == null ? 0 : Number(selectedPrice);
  const total = unitPrice * effectiveQty;
  const offerDiscount = appliedOffer
    ? Math.round(total * appliedOffer.discount_percent) / 100
    : 0;
  const discountedTotal = Math.max(0, total - offerDiscount);
  const isDocumentService = service.name.trim().toLowerCase() === "document services" ||
    service.slug === "document-shipping";
  const configuredFields = (service.fields || []).filter(
    (field) => field.field_key !== "extra_notes"
  );
  const fields = isDocumentService ? [] : configuredFields;
  const shortName = service.name.replace(/\s+services?$/i, "");

  const setField = (key, value) => setFieldValues((prev) => ({ ...prev, [key]: value }));

  const senderErrors = validateParty(sender, "sender", route.from);
  const receiverErrors = validateParty(receiver, "receiver", route.to);
  const fieldErrors = {};
  fields.forEach((f) => {
    if (f.field_type === "checkbox" || f.field_type === "file") return;
    const v = fieldValues[f.field_key];
    if (v === undefined || v === null || String(v).trim() === "") {
      fieldErrors[f.field_key] = `${f.label} is required.`;
    }
  });
  let quantityError = "";
  if (usesQuantity) {
    if (!Number.isInteger(quantity) || quantity < 1) {
      quantityError = limitedQty ? "Enter the weight in kg." : "Enter a quantity of 1 or more.";
    } else if (limitedQty && (quantity < tier.min_quantity || quantity > tier.max_quantity)) {
      quantityError = `Enter a weight between ${tier.min_quantity} and ${tier.max_quantity} kg for this option.`;
    }
  }
  const optionError = carrierLayout && !selectedCarrier ? "Choose a carrier."
    : !tier ? (carrierLayout ? "Choose a weight." : "Choose a shipping option.")
    : subservices.length > 0 && !subservice ? "Choose a delivery option."
    : selectedPrice == null ? "Pricing is not set for this option yet. Please choose another option or contact us."
    : quantityError;
  const hasErrors = Boolean(optionError) ||
    Object.keys(senderErrors).length || Object.keys(receiverErrors).length ||
    Object.keys(fieldErrors).length;

  // Sidebar summary adapts to this service's own fields
  const summarySelectField = fields.find((f) => f.field_type === "select");
  const summaryDateField = fields.find((f) => f.field_type === "date");
  const selectedOpt = summarySelectField ? fieldValues[summarySelectField.field_key] : null;

  const applyOfferCode = async () => {
    const code = offerCodeInput.trim().toUpperCase();
    if (!code) {
      toast.error("Enter an offer code.");
      return;
    }
    setValidatingOffer(true);
    try {
      const response = await validateOfferCode({
        offer_code: code,
        route_direction: direction,
        service_type_id: service.id,
        pricing_tier_id: tier.id,
        sub_service_id: subservice?.id ?? null,
        quantity: effectiveQty,
      });
      setOfferCodeInput(response.data.code);
      setAppliedOffer(response.data);
      toast.success(`${response.data.discount_percent}% offer applied.`);
    } catch (error) {
      setAppliedOffer(null);
      toast.error(error.response?.data?.error || "Could not validate this offer code.");
    } finally {
      setValidatingOffer(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (hasErrors) {
      setShowErrors(true);
      // Tell the person exactly what is wrong, and jump to that field.
      const firstSender = Object.entries(senderErrors)[0];
      const firstReceiver = Object.entries(receiverErrors)[0];
      const firstParty = firstSender
        ? ["sender", ...firstSender]
        : firstReceiver ? ["receiver", ...firstReceiver] : null;
      if (optionError) {
        toast.error(optionError);
        const target = document.getElementById(
          carrierLayout && !selectedCarrier ? "carrier-select"
            : !tier ? (carrierLayout ? "weight-select" : "option-select")
            : limitedQty ? "weight-kg" : "shipping-option"
        );
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
        target?.focus?.();
      } else if (firstParty) {
        const [who, key, message] = firstParty;
        toast.error(`${who === "sender" ? "From" : "To"}: ${message}`);
        document.getElementById(`${who}-${key}`)?.focus();
      } else if (Object.keys(fieldErrors).length) {
        toast.error(Object.values(fieldErrors)[0]);
      } else {
        toast.error("Please fix the highlighted fields.");
      }
      return;
    }
    setSubmitting(true);

    const payload = {
      route_direction: direction,
      service_type_id: service.id,
      pricing_tier_id: tier?.id,
      sub_service_id: subservice?.id ?? null,
      quantity: effectiveQty,
      sender_name: sender.name.trim(),
      sender_country: route.from.name,
      sender_postal_code: sender.postalCode.trim(),
      sender_city: sender.city.trim(),
      sender_province: sender.province.trim(),
      sender_phone: `+${route.from.phoneCode} ${sender.phone}`.trim(),
      sender_address: formatAddress(sender, route.from),
      receiver_name: receiver.name.trim(),
      receiver_country: route.to.name,
      receiver_postal_code: receiver.postalCode.trim(),
      receiver_city: receiver.city.trim(),
      receiver_province: receiver.province.trim(),
      receiver_phone: `+${route.to.phoneCode} ${receiver.phone}`.trim(),
      receiver_address: formatAddress(receiver, route.to),
      field_values: fieldValues,
      notes: "",
      ...(appliedOffer ? { offer_code: appliedOffer.code } : {}),
    };

    try {
      const res = customer
        ? await createShipment(payload)
        : await createGuestShipment({
            ...payload,
            guest_name: sender.name.trim(),
            guest_phone: payload.sender_phone,
          });
      const shipment = res.data.shipment;
      setBooked(shipment);
      downloadShipmentSummary(shipment);
      window.scrollTo({ top: 0 });
    } catch (err) {
      toast.error(err.response?.data?.error || "Could not book your shipment.");
    } finally {
      setSubmitting(false);
    }
  };

  if (booked) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12">
        <div className="card">
        <div className="text-center">
        <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-green-50 text-green-600 mb-4">
          <FiCheckCircle size={28} />
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Shipment requested</h1>
        <p className="text-gray-600">Your booking details have been downloaded. Keep the file to recall your tracking number.</p>
        <p className="mt-3 text-xs font-bold uppercase tracking-wide text-gray-400">Tracking number</p>
        <p className="mt-1 text-2xl font-extrabold text-brand-700">{booked.shipment_number}</p>
        </div>
        <div className="mt-6 grid sm:grid-cols-2 gap-4 border-t border-gray-100 pt-5 text-sm">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Order summary</p>
            <p className="font-semibold text-gray-900">{booked.service_name} — {booked.tier_name}</p>
            {booked.sub_service_name && <p className="text-gray-600">{booked.sub_service_name}</p>}
            {Number(booked.offer_discount_amount || 0) > 0 && (
              <>
                <p className="mt-1 text-gray-500">
                  Subtotal: {money(booked.subtotal_price, booked.currency_code)}
                </p>
                <p className="text-green-700">
                  {booked.offer_code} discount: −{money(booked.offer_discount_amount, booked.currency_code)}
                </p>
              </>
            )}
            <p className="mt-1 font-semibold text-gray-900">
              Total: {money(booked.total_price, booked.currency_code)}
            </p>
            <p className="mt-1 text-gray-500">Booked {new Date(booked.created_at).toLocaleString()}</p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-gray-400 mb-1">Shipment route</p>
            <p className="font-semibold text-gray-900">From: {booked.sender_name}</p>
            <p className="text-gray-600">{booked.sender_address}</p>
            <p className="mt-2 font-semibold text-gray-900">To: {booked.receiver_name}</p>
            <p className="text-gray-600">{booked.receiver_address}</p>
          </div>
        </div>
        <div className="mt-6 flex flex-col gap-2">
          <button type="button" onClick={() => downloadShipmentSummary(booked)}
            className="btn-primary flex items-center justify-center gap-2">
            <FiDownload size={16} /> Download booking details
          </button>
          {customer && <Link to="/account/shipments" className="btn-primary text-center">View My Shipments</Link>}
          <Link to="/track" className="btn-secondary text-center">Track this shipment</Link>
          <Link to={`/services?direction=${direction}`} className="btn-secondary text-center">
            Book another shipment
          </Link>
        </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[70vh] bg-gradient-to-b from-[#f4f8f5] via-white to-white px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto max-w-7xl">
      <Link to={`/services?direction=${direction}`}
        className="mb-5 inline-flex items-center gap-2 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-600 transition hover:bg-gray-100">
        <FiArrowLeft size={14} /> Back to Services
      </Link>
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4 rounded-[2rem] bg-gray-950 px-6 py-6 text-white shadow-xl shadow-gray-900/10 sm:px-8">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.18em] text-emerald-200">
            Booking · Step 02
          </p>
          <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
            Tell us where it’s going.
          </h1>
          <p className="mt-2 text-sm text-white/65">
            {service.name} · {route.label}
            {subservice ? ` · ${subservice.name}` : tier ? ` · ${tier.tier_name}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/10 px-4 py-2 text-xs font-semibold text-white/80">
          <span className="h-2 w-2 rounded-full bg-emerald-300" />
          Your details stay with this booking
        </div>
      </div>
      <form onSubmit={submit} noValidate
        className="grid gap-4 items-start lg:grid-cols-[minmax(0,300px)_minmax(0,1fr)_290px]">
        {/* Left: service information (moved here from the old option page) */}
        <aside className="relative overflow-hidden rounded-[2rem] bg-gray-950 px-6 py-8 text-white shadow-xl shadow-gray-900/10 lg:sticky lg:top-24">
          <div className="absolute -bottom-20 -right-5 h-48 w-48 rounded-full bg-brand-700/25 blur-3xl" />
          <div className="relative">
            <span className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-emerald-100">
              <FiGlobe size={14} /> {route.label}
            </span>
            {service.badge_label && (
              <span className="mb-4 ml-2 inline-block rounded-full bg-brand-400/15 px-3 py-1 text-[11px] font-bold tracking-wide text-emerald-100">
                {service.badge_label}
              </span>
            )}
            <h2 className="text-3xl font-extrabold tracking-tight">{service.name}</h2>
            {service.tagline && <p className="mt-3 text-base font-semibold text-emerald-200">{service.tagline}</p>}
            {service.description && <p className="mt-3 text-sm leading-6 text-white/70">{service.description}</p>}
            {service.coverage_items?.length > 0 && (
              <div className="mt-6 border-t border-white/10 pt-5">
                <p className="mb-3 text-xs font-bold uppercase tracking-wide text-white/50">Included Coverage</p>
                <ul className="space-y-2">
                  {service.coverage_items.map((c) => (
                    <li key={c.id} className="flex gap-2 text-sm text-white/85">
                      <FiCheckCircle className="mt-0.5 shrink-0 text-emerald-300" /> {c.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {service.restrictions?.length > 0 && (
              <div className="mt-6 border-t border-white/10 pt-5">
                <p className="mb-3 text-xs font-bold uppercase tracking-wide text-white/50">Not Allowed</p>
                <ul className="space-y-2">
                  {service.restrictions.map((r) => (
                    <li key={r.id} className="flex gap-2 text-sm text-rose-200">
                      <span aria-hidden="true">•</span> {r.text}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>

        <div className="space-y-4 min-w-0">
          {/* Options: carrier + weight (or a single option list) */}
          <div className="card rounded-2xl border-gray-100 p-5 shadow-lg shadow-gray-900/[0.04]">
            <p className="mb-4 flex items-center gap-2 text-sm font-bold text-brand-800">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-100 text-xs">01</span>
              Choose your shipping option
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              {carrierLayout ? (
                <>
                  <div>
                    <label htmlFor="carrier-select" className="mb-1 block text-xs font-semibold text-gray-600">Carrier</label>
                    <select id="carrier-select" value={selectedCarrier}
                      onChange={(e) => {
                        const name = e.target.value;
                        setSelectedCarrier(name);
                        const current = tiers.find((t) => t.id === selectedTierId);
                        if (name && current && !(current.sub_services || []).some((x) => x.name === name)) {
                          setSelectedTierId(null);
                        }
                      }}
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm">
                      <option value="">Select a carrier</option>
                      {carriers.map((name) => <option key={name} value={name}>{name}</option>)}
                    </select>
                    {showErrors && !selectedCarrier && <p className="mt-1 text-xs text-red-600">Choose a carrier.</p>}
                  </div>
                  <div>
                    <label htmlFor="weight-select" className="mb-1 block text-xs font-semibold text-gray-600">Weight</label>
                    <select id="weight-select" value={selectedTierId ?? ""}
                      onChange={(e) => setSelectedTierId(e.target.value ? Number(e.target.value) : null)}
                      className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm">
                      <option value="">Select a weight</option>
                      {weightTiers.map((t) => {
                        const sub = (t.sub_services || []).find((x) => x.name === selectedCarrier);
                        const p = sub?.[priceKey];
                        return (
                          <option key={t.id} value={t.id}>
                            {weightLabel(t.tier_name)}{p != null ? ` — ${money(p, currencyCode)}${t.max_quantity != null ? " per kg" : ""}` : ""}
                          </option>
                        );
                      })}
                    </select>
                    {showErrors && !tier && <p className="mt-1 text-xs text-red-600">Choose a weight.</p>}
                  </div>
                </>
              ) : (
                <div className="sm:col-span-2">
                  <label htmlFor="option-select" className="mb-1 block text-xs font-semibold text-gray-600">Shipping option</label>
                  <select id="option-select" value={selectedTierId ?? ""}
                    onChange={(e) => setSelectedTierId(e.target.value ? Number(e.target.value) : null)}
                    className="w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm">
                    <option value="">Select an option</option>
                    {tiers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.tier_name}{t[priceKey] != null && !(t.sub_services || []).length ? ` — ${money(t[priceKey], currencyCode)}` : ""}
                      </option>
                    ))}
                  </select>
                  {showErrors && !tier && <p className="mt-1 text-xs text-red-600">Choose a shipping option.</p>}
                </div>
              )}
            </div>

            {!carrierLayout && tier && subservices.length > 0 && (
              <div id="shipping-option" tabIndex={-1} className="mt-4">
                <p className="mb-2 text-xs font-semibold text-gray-600">{tier.tier_name} sub-services</p>
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {subservices.map((option) => (
                    <button key={option.id} type="button"
                      onClick={() => setSelectedSubserviceId(option.id)}
                      aria-pressed={subservice?.id === option.id}
                      className={`flex items-center gap-2 rounded-lg border-2 px-2 py-1.5 text-left transition-colors
                        ${subservice?.id === option.id ? "border-brand-500 bg-brand-50" : "border-gray-200 hover:border-gray-300"}`}>
                      <span>{option.icon || "📦"}</span>
                      <span className="flex-1 text-xs font-semibold text-gray-900">{option.name}</span>
                      <span className="text-xs font-bold text-gray-900">{money(option[priceKey], currencyCode)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {usesQuantity && tier && (
              <div className="mt-4">
                <label htmlFor="weight-kg" className="mb-1 block text-xs font-semibold text-gray-600">
                  {limitedQty ? `Exact weight in kg (${tier.min_quantity}–${tier.max_quantity})` : "Quantity"}
                </label>
                <div className="inline-flex items-center gap-2">
                  <button type="button" aria-label="Decrease"
                    onClick={() => setQuantity((q) => Math.max(tier.min_quantity ?? 1, (Number(q) || 1) - 1))}
                    className="rounded-lg border border-gray-200 p-2.5 hover:bg-gray-100"><FiMinus size={14} /></button>
                  <input id="weight-kg" type="number" inputMode="numeric" min={tier.min_quantity ?? 1}
                    max={tier.max_quantity ?? undefined} value={quantity}
                    onChange={(e) => setQuantity(e.target.value === "" ? "" : parseInt(e.target.value, 10))}
                    className="w-24 rounded-lg border border-gray-200 px-3 py-2 text-center text-sm" />
                  <button type="button" aria-label="Increase"
                    onClick={() => setQuantity((q) => Math.min(tier.max_quantity ?? Infinity, (Number(q) || 0) + 1))}
                    className="rounded-lg border border-gray-200 p-2.5 hover:bg-gray-100"><FiPlus size={14} /></button>
                </div>
                {quantityError && <p className="mt-1 text-xs text-red-600">{quantityError}</p>}
              </div>
            )}

            {tier && (!carrierLayout || selectedCarrier) && (
              <div className="mt-4 flex items-center justify-between rounded-xl bg-brand-50 px-4 py-3">
                <span className="text-sm text-gray-600">
                  {carrierLayout ? `${selectedCarrier} · ${weightLabel(tier.tier_name)}` : tier.tier_name}
                  {usesQuantity && effectiveQty > 1 ? ` × ${effectiveQty}${limitedQty ? " kg" : ""}` : ""}
                </span>
                <span className="text-lg font-extrabold text-brand-800">
                  {selectedPrice == null ? "Price not set" : money(unitPrice * effectiveQty, currencyCode)}
                </span>
              </div>
            )}
            {carrierLayout && (!selectedCarrier || !tier) && (
              <p className="mt-3 text-xs text-gray-500">Choose a carrier and a weight to see the price.</p>
            )}
            {showErrors && optionError && !quantityError && !(carrierLayout && !selectedCarrier) && tier && (
              <p className="mt-2 text-xs text-red-600">{optionError}</p>
            )}
          </div>

          <p className="flex items-center gap-2 text-sm font-bold text-brand-800">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-100 text-xs">02</span>
            Pickup and delivery contacts
          </p>
          <div className="grid gap-3 2xl:grid-cols-2">
            <PartyCard letter="A" title="From" subtitle="Pickup contact and address" who="sender"
              value={sender} onChange={(key, value) => setSender((current) => ({ ...current, [key]: value }))}
              errors={senderErrors} showErrors={showErrors} country={route.from} compact />
            <PartyCard letter="B" title="To" subtitle="Recipient and delivery address" who="receiver"
              value={receiver} onChange={(key, value) => setReceiver((current) => ({ ...current, [key]: value }))}
              errors={receiverErrors} showErrors={showErrors} country={route.to} compact />
          </div>

        {fields.length > 0 && (
          <div className="card ">
            <h2 className="font-bold text-gray-900 text-lg mb-4">{shortName} details</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
              {fields.map((f) => (
                <DynamicField key={f.id}
                  field={f}
                  value={fieldValues[f.field_key]}
                  onChange={(v) => setField(f.field_key, v)}
                  error={fieldErrors[f.field_key]} showError={showErrors} />
              ))}
            </div>
          </div>
        )}
        </div>

        {/* Summary */}
        <div className="card space-y-3 rounded-2xl border-gray-100 p-4 shadow-lg shadow-gray-900/[0.04] lg:sticky lg:top-24">
          <p className="font-bold text-gray-900 text-sm">Your route</p>
          <div className="space-y-3 text-sm">
            <div className="flex items-start gap-3">
              <span className="mt-1 w-3.5 h-3.5 rounded-full border-2 border-gray-900 flex items-center justify-center">
                <span className="w-1.5 h-1.5 rounded-full bg-gray-900" />
              </span>
              <div>
                <p className="text-[10px] font-bold tracking-wide text-gray-400">FROM</p>
                <p className="text-gray-900 font-semibold">{sender.postalCode || `Enter ${route.from.postalLabel}`}</p>
                <p className="text-xs text-gray-400">{route.from.shortName}</p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <span className="mt-1 w-3.5 h-3.5 rounded-full border-2 border-brand-600 flex items-center justify-center">
                <span className="w-1.5 h-1.5 rounded-full bg-brand-600" />
              </span>
              <div>
                <p className="text-[10px] font-bold tracking-wide text-gray-400">TO</p>
                <p className="text-gray-900 font-semibold">{receiver.postalCode || `Enter ${route.to.postalLabel}`}</p>
                <p className="text-xs text-gray-400">{route.to.shortName}</p>
              </div>
            </div>
          </div>
          <div className="border-t border-gray-100 pt-3 text-sm space-y-1.5">
            {summarySelectField && (
              <div className="flex justify-between">
                <span className="text-gray-400">{summarySelectField.label.replace(/\s+size$/i, "")}</span>
                <span className="text-gray-900 font-semibold">{selectedOpt ? splitOption(selectedOpt).title : "—"}</span>
              </div>
            )}
            {carrierLayout && tier && (
              <div className="flex justify-between gap-3">
                <span className="text-gray-400">Weight</span>
                <span className="text-gray-900 font-semibold text-right">
                  {weightLabel(tier.tier_name)}{limitedQty && effectiveQty ? ` · ${effectiveQty} kg` : ""}
                </span>
              </div>
            )}
            {subservice && (
              <div className="flex justify-between gap-3">
                <span className="text-gray-400">{carrierLayout ? "Carrier" : "Delivery sub-service"}</span>
                <span className="text-gray-900 font-semibold text-right">{subservice.name}</span>
              </div>
            )}
            {summaryDateField && (
              <div className="flex justify-between">
                <span className="text-gray-400">{summaryDateField.label.replace(/\s+date$/i, "")}</span>
                <span className="text-gray-900 font-semibold">
                  {fieldValues[summaryDateField.field_key] || "Choose a date"}
                </span>
              </div>
            )}
            <div className="border-t border-gray-100 pt-2">
              <AutoApplyOffer code={searchParams.get("offer")} ready={!!tier && selectedPrice != null} apply={applyOfferCode} />
              <label htmlFor="offer-code" className="mb-1 block text-xs font-semibold text-gray-600">
                Offer code
              </label>
              <div className="flex gap-1.5">
                <input id="offer-code" value={offerCodeInput}
                  onChange={(event) => {
                    setOfferCodeInput(event.target.value.toUpperCase());
                    setAppliedOffer(null);
                  }}
                  placeholder="Enter code"
                  className="min-w-0 flex-1 rounded-lg border border-gray-200 px-2 py-1.5 text-xs uppercase" />
                <button type="button" onClick={applyOfferCode}
                  disabled={validatingOffer || !tier || selectedPrice == null}
                  className="rounded-lg border border-brand-200 px-2 py-1.5 text-xs font-semibold text-brand-700 disabled:opacity-50">
                  {validatingOffer ? "Checking…" : "Apply"}
                </button>
              </div>
              {appliedOffer && (
                <p className="mt-1 text-xs font-semibold text-green-700">
                  {appliedOffer.code} applied ({appliedOffer.discount_percent}% off)
                </p>
              )}
            </div>
            {appliedOffer && (
              <div className="flex justify-between text-green-700">
                <span>Offer discount</span>
                <span>−{money(offerDiscount, currencyCode)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-gray-400">Total</span>
              <span className="text-gray-900 font-extrabold">
                {selectedPrice == null
                  ? (carrierLayout && (!selectedCarrier || !tier) ? "Choose carrier & weight" : `${currencyCode} price not set`)
                  : money(discountedTotal, currencyCode)}
              </span>
            </div>
          </div>
          <button type="submit" disabled={submitting} className="btn-primary w-full">
            {submitting ? "Submitting…" : "Review shipment"}
          </button>
          <p className="text-xs text-gray-400 text-center">No payment at this step</p>
        </div>

      </form>

      </div>
    </div>
  );
}