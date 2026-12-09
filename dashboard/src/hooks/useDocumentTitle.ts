import { useEffect } from 'react';

/**
 * Custom hook to set document title dynamically.
 * Automatically appends " | WhatsMefy" suffix.
 */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${title} | WhatsMefy`;

    return () => {
      document.title = previousTitle;
    };
  }, [title]);
}
