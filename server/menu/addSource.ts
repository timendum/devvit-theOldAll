import type { UiResponse } from "@devvit/web/shared";

/** Menu endpoint body: shows the form (registered as `addSource` in devvit.json) with one string field. */
export function handleMenuAction(): UiResponse {
  return {
    showForm: {
      name: "addSource",
      form: {
        title: "Add or check source subreddit",
        acceptLabel: "Submit",
        fields: [
          { type: "string", name: "subredditName", label: "Subreddit name", required: true },
        ],
      },
    },
  };
}
