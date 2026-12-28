import { useEffect, type ReactNode } from "react";
import { USAGE_QUESTION_PLACE_ID } from "../utils/usage-question-place";

/** The question to new accounts links here. */
const SECTION_ID = "usage";

function Topic({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h3 className="mt-6 mb-2 font-semibold text-lg">{title}</h3>
      {children}
    </>
  );
}

/**
 * Every statement here is a promise that the code of `product-analytics`
 * keeps. Change both together.
 */
export function UsageDataSection() {
  // Effect: scrolls to this section when the address names it. The page can
  // load after the browser looked for it.
  useEffect(() => {
    if (window.location.hash === `#${SECTION_ID}`)
      document.getElementById(SECTION_ID)?.scrollIntoView();
  }, []);
  return (
    // The header of the website covers the top of the page.
    <section id={SECTION_ID} className="mb-8 scroll-mt-28 leading-relaxed">
      <h2 className="mt-5 mb-4 font-bold text-2xl">
        2. How We Measure the Use of Memex
      </h2>
      <p className="my-4">
        We want to see where people get stuck, without seeing what they save.
        This section covers our website, the web app, the mobile app and the
        browser extension, with an account on memex.garden or on a self-hosted
        server. Our Obsidian plugin sends us no usage data.
      </p>

      <Topic title="What we count">
        <ul className="my-4 ms-9 list-disc ps-6">
          <li className="mb-2">
            The pages of our website and of Memex that you open, for how long,
            and how far you scroll.
          </li>
          <li className="mb-2">
            The controls you click, repeated fast clicks, and clicks that do
            nothing.
          </li>
          <li className="mb-2">
            The setup steps you see, and which AI app you choose to connect.
          </li>
          <li className="mb-2">
            The type of each item you save, such as article or video. Never its
            title, address or text.
          </li>
          <li className="mb-2">
            The type of each search, whether it worked and how many results it
            had. Never what you searched for.
          </li>
          <li className="mb-2">
            Which part of Memex had an error and how serious it was.
          </li>
          <li className="mb-2">
            Your browser, operating system, type of device, screen and window
            size and Memex version, whether the browser extension is installed
            or its install window was blocked, and the website or campaign that
            brought you here.
          </li>
        </ul>
      </Topic>

      <Topic title="Before you choose">
        <p className="my-4">
          We count this on our website, in Memex while you have no account, and
          in the first 14 days of a new account. What we connect before you
          choose depends on where you are and what you use.
        </p>
        <ul className="my-4 ms-9 list-disc ps-6">
          <li className="mb-2">
            <strong>Outside Europe,</strong> your browser keeps a random code,
            so that your visits belong together. When you create an account in
            the same browser, we connect them to a code for that account.
          </li>
          <li className="mb-2">
            <strong>
              In the European Economic Area, the United Kingdom and Switzerland,
            </strong>{" "}
            we count without knowing who you are. We connect pages that you open
            on the same day, but nothing after that and nothing to an account.
            We set no cookies, keep no code in your browser and attach no name,
            email address or account code. The same applies when we cannot tell
            where you are, or when your browser sends the Global Privacy Control
            signal.
          </li>
          <li className="mb-2">
            <strong>
              In the mobile app, in the browser extension and on a self-hosted
              server,
            </strong>{" "}
            we count nothing.
          </li>
        </ul>
        <p className="my-4">
          Our provider Cloudflare tells your browser from which country you
          visit. We use this only to decide whether we have to ask first, and do
          not store it with the usage data. With the code of your account or
          with your answer, your browser also keeps the date on which you
          created your account, so that the counting ends in time and a yes
          counts only for this account. With a code, it also keeps when your
          visit started, the full address of its first page and the website you
          came from. We receive only what is in the list above.
        </p>
        <p className="my-4">
          To tell visitors without a code apart, our provider PostHog turns your
          IP address and the technical description that your browser sends of
          itself into a temporary code, with a random key that changes every
          day. It then removes the IP address and this description from the
          data, and deletes the key a few days later.
        </p>
      </Topic>

      <Topic title="If you allow it">
        <p className="my-4">
          We ask each new account once, and in Europe also on our website. If
          you choose “Allow”, we connect the data above to a code for your
          account, with the visits from the same browser since your answer. We
          also add:
        </p>
        <ul className="my-4 ms-9 list-disc ps-6">
          <li className="mb-2">
            The actions you use in the browser extension, such as “save page”,
            “save TikTok” or “add tag”, whether they worked and how long they
            took. Never the address, title or text of a page you visit.
          </li>
          <li className="mb-2">
            Screen recordings of our website, the web app and the mobile app
            while you are signed in. We never record the browser extension or
            the pages you visit with it.
          </li>
        </ul>
        <p className="my-4">
          All of this ends 14 days after you created your account. Your browser
          keeps the code until then, or until you sign out or turn this off.
        </p>
        <p className="my-4">
          If you use a self-hosted server, Memex replaces its address with the
          word “self-hosted” in the usage data and leaves out the website you
          came from. As with every request to another website, your browser
          still tells PostHog the address that the request comes from. That
          address is not part of the usage data. The owner of a server can also
          turn off this question for everyone on it.
        </p>
      </Topic>

      <Topic title="What recordings hide">
        <p className="my-4">
          Before a recording leaves your device, Memex replaces all text with
          stars, including everything you type. It removes images, videos,
          formulas, embedded pages, link addresses and page titles. A page, PDF
          or video that you open in the reader is one empty box. We see the
          layout of Memex, where the pointer moves, how you scroll, what you
          click and when you type. The stars show only if a text is short,
          medium or long.
        </p>
      </Topic>

      <Topic title="A code instead of your name">
        <p className="my-4">
          We calculate the code from the ID of your account, or on a self-hosted
          server from a random key that only your account has. PostHog gets the
          code, but not your name, email address or account ID. This data is
          pseudonymous, not fully anonymous: we have the list of accounts on
          memex.garden, so we could calculate the code again and find your data.
          We do this only to delete your data, or to look into a problem that
          you report to us.
        </p>
      </Topic>

      <Topic title="Who processes it, and for how long">
        <p className="my-4">
          PostHog stores this data for us in the United States. It takes part in
          the EU-U.S. Data Privacy Framework, which sets rules for data that
          comes from Europe. We have turned off location lookup and the storage
          of IP addresses. We use an AI service from Anthropic to summarize
          where people get stuck. It reads the usage data described here, which
          contains nothing you saved. Recordings are deleted after about 30
          days, and other usage data after about one year.
        </p>
      </Topic>

      <Topic title="Change your mind">
        <p className="my-4">
          If you have an account, turn <strong>Help improve Memex</strong> on or
          off in <strong>Settings &gt; Account</strong> at any time in your
          first 14 days. If you turn it off or choose “No thanks”, your account
          sends none of the data above. Your other devices and the browser
          extension follow when they load your settings again. After 14 days
          Memex sends none of it for your account, whatever you chose, and the
          setting goes away.
        </p>
        <p className="my-4">
          If you have no account or are signed out, choose here on memex.garden.
          The mobile app and self-hosted servers count nothing then, so there is
          nothing to choose. Your answer stays in this browser, and counts for
          the account that you create with it. If you sign in to an account that
          has its own answer, only a later no from here replaces it. When you
          sign out, this browser forgets a yes. It remembers a no, also for
          other people who use it, until somebody chooses again or signs in to
          an account with a yes.
        </p>
        {/* The website shows the question here. */}
        <div id={USAGE_QUESTION_PLACE_ID} />
        <p className="my-4">
          When you delete your account, Memex stops sending its usage data from
          the tab you use, and then deletes the usage data and recordings of the
          account. Close other tabs with Memex and sign out on your other
          devices before that, because they can send more until they notice that
          the account is gone. A self-hosted server sends us only the random key
          of the account for the deletion. Data that your browser could not send
          at first, such as without internet, can arrive after the deletion. We
          cannot find it again, nor what we counted without a code, so both stay
          until their time is over. To delete your usage data and keep your
          account, write to privacy@memex.garden.
        </p>
      </Topic>

      <Topic title="What this choice does not change">
        <p className="my-4">
          Some records do not depend on this choice and do not go to PostHog.
          You see the first two in{" "}
          <strong>Settings &gt; Search &amp; activity</strong>. A self-hosted
          server keeps those two to itself.
        </p>
        <ul className="my-4 ms-9 list-disc ps-6">
          <li className="mb-2">
            <strong>Search history.</strong> Memex keeps what you searched for
            and which items it found, with your account, until you delete your
            account.
          </li>
          <li className="mb-2">
            <strong>Speed of searches.</strong> For each search, Memex stores
            when and where in Memex you searched, the type of the search, the
            kinds of filters, how long it took, the number of results, and your
            country and continent, with your account and for 180 days. What you
            searched for is not part of this record.
          </li>
          <li className="mb-2">
            <strong>Errors.</strong> When something fails, Memex sends a
            technical error report to our provider Sentry, without your account
            and without what you saved.
          </li>
        </ul>
      </Topic>
    </section>
  );
}
