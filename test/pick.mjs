// What a client sends back when a person picks yes, and otherwise.
export const pick = (action, req) => ({
  action,
  content: action === "accept" ? { answer: req.params.requestedSchema.properties.answer.enum.at(-1) } : {},
});
