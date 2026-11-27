"use client";
import { createContext, useContext } from "react";
import type { Engine } from "@/lib/engine";

/** The connected engine (live or saved data), for steps that only receive callbacks. */
export const EngineContext = createContext<Engine | null>(null);
export const useEngine = () => useContext(EngineContext);
