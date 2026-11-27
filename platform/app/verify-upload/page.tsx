"use client";
import { useState } from "react";
import { UploadStep } from "@/components/steps/upload";

// Test-only host for the Upload step: shows the dataset id it hands back.
export default function Page() {
  const [id, setId] = useState<string | null>(null);
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4">
      <UploadStep onReady={setId} />
      {id && <p data-testid="dataset-id" className="text-small">{id}</p>}
    </main>
  );
}
