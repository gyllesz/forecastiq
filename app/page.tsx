import { contributors } from "@/lib/contributors";
import { hero, steps, type Shot } from "@/lib/shots";
import { TryLive } from "@/components/wake-live-app";

const PHONE_MAX = "(max-width: 599px)";

function ShotImage({ shot, eager = false }: { shot: Shot; eager?: boolean }) {
  return (
    <picture className="shot-img">
      <source
        media={PHONE_MAX}
        srcSet={shot.phone.src}
        width={shot.phone.width}
        height={shot.phone.height}
      />
      <img
        src={shot.desktop.src}
        width={shot.desktop.width}
        height={shot.desktop.height}
        style={{ maxWidth: shot.desktop.width }}
        alt={shot.alt}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : undefined}
        decoding="async"
      />
    </picture>
  );
}

export default function Home() {
  return (
    <main className="wrap">
      <header className="hero">
        <div>
          <h1>ForecastIQ</h1>
          <p className="lede">Demand forecasts per brand, tested against simple baselines.</p>
          <p className="award">2nd Place at the Lilly × WSU Hackathon, 16 Oct 2026</p>
          <TryLive />
        </div>
        <ShotImage shot={hero} eager />
      </header>

      <section className="walkthrough" id="walkthrough">
        <h2>Walkthrough</h2>
        <video
          controls
          muted
          playsInline
          preload="metadata"
          poster="/video/walkthrough-poster.png"
          width={1440}
          height={900}
          aria-label="Silent walkthrough of ForecastIQ on invented data: upload, snapshot, plan with a changed month and an external factor, report."
        >
          <source src="/video/walkthrough.mp4" type="video/mp4" />
          <source src="/video/walkthrough.webm" type="video/webm" />
        </video>
      </section>

      <div className="band">
        <section>
          <h2>The problem</h2>
          <p>
            A finance analyst plans how many units wholesalers will order each month, then has to
            explain why the forecast changed. They work in Excel, not statistics. Orders swing when
            wholesalers stock up or run stock down, so a month can look like a drop in demand when
            pharmacies sold as much as ever.
          </p>
        </section>
        <section>
          <h2>How it picks a method</h2>
          <ol>
            <li>Each method sees only the orders up to a past cutoff.</li>
            <li>It forecasts the next months, and the forecast is compared with what was actually ordered.</li>
            <li>The cutoff moves forward and the test repeats. Every method is tested on the same months.</li>
            <li>
              Methods are ranked by WAPE (total miss as a percentage of total orders) against simple
              baselines. Each brand is forecast with its best one.
            </li>
          </ol>
        </section>
        <section>
          <h2>Result</h2>
          <p>2nd Place at the Lilly × WSU Hackathon, Launch Pad, Factory of the Future, 16 Oct 2026.</p>
        </section>
      </div>

      {steps.map((step) => (
        <section className="step" key={step.title} id={step.shot.slot}>
          <div>
            <h2>{step.title}</h2>
            <p>{step.text}</p>
          </div>
          <ShotImage shot={step.shot} />
        </section>
      ))}

      <section className="team-wrap">
        <h2>Who did what</h2>
        <div className="team">
          {contributors.map((person) => (
            <div className="person" key={person.name}>
              <h3>
                <a href={person.linkedin}>{person.name}</a>
              </h3>
              <p className="role">{person.role}</p>
              <p>{person.did}</p>
            </div>
          ))}
        </div>
      </section>

      <footer className="foot">
        <section>
          <h2>Built with</h2>
          <dl className="facts">
            <div>
              <dt>Engine</dt>
              <dd>Python and pandas, served by FastAPI, with Excel export</dd>
            </div>
            <div>
              <dt>Tests</dt>
              <dd>170 passing pytest tests</dd>
            </div>
            <div>
              <dt>App</dt>
              <dd>Next.js, TypeScript, Tailwind CSS, shadcn/ui, Recharts</dd>
            </div>
          </dl>
        </section>
        <section>
          <h2>Data</h2>
          <p>Every product image uses invented brands, wholesalers and orders.</p>
        </section>
      </footer>
    </main>
  );
}
