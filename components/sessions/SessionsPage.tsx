"use client";

import { Page, PageHeader } from "@/components/ui";
import { SessionsScoped } from "./SessionsSheet";

export function SessionsPage() {
  return (
    <Page width="narrow">
      <PageHeader title="Sessions" subtitle="Every agent run on every runtime, with what needs you first." />
      <SessionsScoped />
    </Page>
  );
}
