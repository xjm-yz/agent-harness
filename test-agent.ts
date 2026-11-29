export function greetFromCline(name: string = "Cline"): string {
  const message = `Hello from ${name}!`;
  console.log(message);
  return message;
}

greetFromCline();
