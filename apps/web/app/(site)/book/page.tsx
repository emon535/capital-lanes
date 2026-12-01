import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { MIN_LEAD_MINUTES, londonParts } from "@capitallanes/booking";
import {
  FIRST_RIDE_DISCOUNT_PERCENT,
  VEHICLE_CLASSES,
  VEHICLE_LABELS,
  VEHICLE_SPECS,
  type VehicleClass,
} from "@capitallanes/pricing";
import { randomUUID } from "node:crypto";
import { BookingForm } from "@/components/BookingForm";
import { Bag, Users } from "@/components/home/Icons";
import { SiteFooter, SiteNav } from "@/components/home/SiteChrome";
import { CONTACT, VEHICLES, fleetPhoto } from "@/content/site";
import { bookingEnabled } from "@/lib/booking/mail";
import { quoteForJourney } from "@/lib/journey-quote";

export const metadata: Metadata = {
  title: "Book your journey",
  robots: { index: false },
};

type SP = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => {
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s.slice(0, 200) : undefined;
};

const plural = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;

export default async function BookPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const from = one(sp.from);
  const to = one(sp.to);
  const fromId = one(sp.fromId);
  const toId = one(sp.toId);
  const car = VEHICLE_CLASSES.find((v) => v === one(sp.car)) as VehicleClass | undefined;
  const paxN = Number(one(sp.pax));
  const pax = Number.isInteger(paxN) && paxN > 0 ? paxN : 1;
  const s = one(sp.s);
  const bags = one(sp.bags);
  const note = one(sp.note);

  const backToQuote = `/quote?${new URLSearchParams(
    Object.entries({ from, fromId, to, toId, date: one(sp.date), time: one(sp.time), pax: String(pax), car, bags, note }).filter(
      (e): e is [string, string] => !!e[1],
    ),
  )}`;

  // The booking page always starts from a priced journey.
  if (!from || !to || !car || VEHICLE_SPECS[car].passengers < pax) redirect(backToQuote);

  // Default pick-up: what the quote had, else an hour or so from now (London).
  const soon = londonParts(new Date(Date.now() + (MIN_LEAD_MINUTES + 15) * 60000));
  const date = one(sp.date) && /^\d{4}-\d{2}-\d{2}$/.test(one(sp.date)!) ? one(sp.date)! : soon.date;
  const time = one(sp.time) && /^\d{2}:\d{2}$/.test(one(sp.time)!) ? one(sp.time)! : soon.time.slice(0, 4) + "0";

  const enabled = bookingEnabled();
  const q = enabled ? await quoteForJourney({ from, fromId, to, toId, vehicles: [car], time, sessionToken: s }) : null;
  const quote = q?.ok ? q.quotes[car] : undefined;
  const info = VEHICLES[car];
  const spec = VEHICLE_SPECS[car];

  return (
    <>
      <header className="hero" style={{ minHeight: 0, padding: "104px 0 0" }}>
        <SiteNav />
      </header>
      <main className="sec qpage">
        <div className="wrap" style={{ maxWidth: 1160 }}>
          <section className="qres2" aria-labelledby="bk-title">
            <aside className="qtrip">
              <p className="eyebrow">Your journey</p>
              <ol className="trip">
                <li>
                  <span>Pick-up</span>
                  <b>{from}</b>
                </li>
                <li>
                  <span>Drop-off</span>
                  <b>{to}</b>
                </li>
              </ol>
              <div className="bk-car">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={fleetPhoto(info, 600)} alt={info.photoAlt} width={600} height={375} />
                <div>
                  <b>{VEHICLE_LABELS[car]}</b>
                  <span className="model">{info.model}</span>
                  <ul className="cap">
                    <li>
                      <Users size={15} /> {plural(pax, "passenger", "passengers")}
                    </li>
                    <li>
                      <Bag size={15} /> {spec.suitcases} cases + {spec.handLuggage} small
                    </li>
                  </ul>
                </div>
              </div>
              {note && (
                <ul className="meta">
                  <li>{note}</li>
                </ul>
              )}
              <Link href={backToQuote} className="btn btn-dark">
                Change journey or car
              </Link>
            </aside>

            <div className="qcars">
              <p className="eyebrow">Book online</p>
              <h1 id="bk-title" className="h2" style={{ marginTop: 10 }}>
                Confirm your <em>booking.</em>
              </h1>
              {quote ? (
                <BookingForm
                  journey={{ from, fromId, to, toId, s, pax, car, bags, note, date, time }}
                  quotedPence={quote.pricePence}
                  discountPercent={FIRST_RIDE_DISCOUNT_PERCENT}
                  minDate={londonParts(new Date()).date}
                  phoneDisplay={CONTACT.phoneDisplay}
                  phoneHref={CONTACT.phoneHref}
                  submissionId={randomUUID()}
                />
              ) : (
                <div className="book-now" role="status">
                  <p>
                    {enabled ? "We could not price this journey online just now." : "Online booking is not open yet."} To
                    book, <a href={CONTACT.phoneHref}>call {CONTACT.phoneDisplay}</a> or{" "}
                    <a href={CONTACT.whatsappHref} target="_blank" rel="noopener noreferrer">
                      message us on WhatsApp
                    </a>
                    .
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
