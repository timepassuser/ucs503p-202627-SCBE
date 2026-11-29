import crypto from "node:crypto";

export function calculateQuizEvaluation(exam, format, result) {
  if (!exam || String(exam.title).toLowerCase() !== "quiz") throw new Error("Assign this sheet to its quiz examination first");
  const courseCode = String(result.metadata?.course_code || "").trim().toUpperCase();
  if (!courseCode || courseCode !== String(exam.courseCode || "").trim().toUpperCase()) throw new Error("The detected course does not match the assigned examination");
  const setCode = String(result.metadata?.set_code || "").trim().toUpperCase();
  if (!setCode) throw new Error("The quiz set code was not detected; grading cannot select an answer key safely");
  const matches = format.sets.filter((set) => String(set.ocrSetCode || "").trim().toUpperCase() === setCode);
  if (matches.length !== 1) throw new Error(`No unique set matches detected set code ${setCode}; configure the quiz set mapping`);
  const set = matches[0];
  if (set.ocrTemplate && result.template && set.ocrTemplate !== result.template) throw new Error("The OCR template does not match the selected set's mapping");
  if (!set.answerKey) throw new Error(`Add an answer key for ${set.name} before grading`);
  if (!set.questions.length || set.questions.some((question) => question.type !== "mcq_single" || question.subparts?.length)) throw new Error("Automatic grading supports only sets of MCQ questions without subparts");
  const responses = result.questions;
  if (!Array.isArray(responses)) throw new Error("No OCR responses are available");
  const responseMap = new Map();
  for (const response of responses) {
    const number = String(response.question_number ?? "").trim();
    if (!number || responseMap.has(number)) throw new Error("OCR responses contain missing or duplicate question numbers");
    responseMap.set(number, response);
  }
  const numbers = set.questions.map((question) => String(question.number).trim());
  if (new Set(numbers).size !== numbers.length || numbers.length !== responseMap.size || numbers.some((number) => !responseMap.has(number))) throw new Error("OCR question numbers do not match the saved set format exactly");
  if (Object.keys(set.answerKey).length !== numbers.length || numbers.some((number) => !Object.hasOwn(set.answerKey, number))) throw new Error("The answer key does not match the saved set format");
  const questions = set.questions.map((question, index) => {
    const number = numbers[index];
    const response = responseMap.get(number);
    const option = String(response.option || "").trim().toUpperCase();
    const correctOption = String(set.answerKey[number] || "").trim().toUpperCase();
    const max = Number(question.totalMarks);
    if (response.review_required || !/^[ABCD]$/.test(option)) throw new Error(`Review the OCR response for question ${number} before grading`);
    if (!/^[ABCD]$/.test(correctOption)) throw new Error(`Invalid answer key for question ${number}`);
    if (!Number.isFinite(max) || max < 0) throw new Error(`Invalid marks for question ${number}`);
    const correct = option === correctOption;
    return { questionNumber: number, option, correct, marks: correct ? max : 0, max };
  });
  const signature = crypto.createHash("sha256").update(JSON.stringify({ examId: exam.id, courseCode, setCode, setId: set.id, template: result.template, key: set.answerKey, questions })).digest("hex");
  return { signature, setName: set.name, questions, total: questions.reduce((sum, question) => sum + question.marks, 0), max: questions.reduce((sum, question) => sum + question.max, 0) };
}
