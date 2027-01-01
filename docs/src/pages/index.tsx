import Link from "@docusaurus/Link"
import useBaseUrl from "@docusaurus/useBaseUrl"
import React from "react"

export default function HomePage() {
  return (
    <main
      style={{
        // maxWidth: 1200,
        height: "100vh",
        margin: "0 auto",
        padding: "96px 24px",
        backgroundImage: "radial-gradient(ellipse 60% 40% at 50% 0%, rgba(37, 99, 235, 0.14), transparent 70%)",
      }}
    >
      {/* Hero */}

      <section
        style={{
          textAlign: "center",
          marginBottom: 96,
        }}
      >
        <div
          style={{
            width: 80,
            height: 80,
            borderRadius: 20,
            // background: "var(--ifm-color-primary)",
            margin: "0 auto 24px",
          }}
        >
          <img src={useBaseUrl("/images/logo.svg")} alt="0xPay" width={80} height={80} />
        </div>

        <h1
          style={{
            fontSize: 56,
            marginBottom: 20,
            fontWeight: 700,
          }}
        >
          0xPay
        </h1>

        <p
          style={{
            fontSize: 22,
            maxWidth: 720,
            margin: "0 auto",
            color: "var(--ifm-font-color-secondary)",
            lineHeight: 1.7,
          }}
        >
          Developer documentation for integrating cryptocurrency payments, managing projects, processing webhooks and
          interacting with the API.
        </p>

        <div
          style={{
            marginTop: 48,
            display: "flex",
            justifyContent: "center",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <Link className="button button--primary button--lg" to="/docs/overview">
            Overview
          </Link>

          <Link className="button button--secondary button--lg" to="/docs/core-concepts/project">
            Docs
          </Link>
        </div>
      </section>
    </main>
  )
}
