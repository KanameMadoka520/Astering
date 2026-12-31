//! Bound the live image set, not the number of pictures in a meal. Never
//! publish a partial analysis. A size rejection subdivides only the portion
//! that failed, and successful portions are never sent as images again.
use super::*;
use std::collections::VecDeque;

const MAX_GROUP: usize = 8;
// Leave room for the JSON envelope, model settings and instructions.
const WIRE_PICTURES: usize = 10 * 1024 * 1024 - 64 * 1024;
const BATCH: &str = "\nPhoto batch. This is only part of one meal. Describe distinct visible items, count, preparation, portion cues and distinctive details that help match other views. Estimate this subset only. Do not extrapolate to other dishes from the overall description or manual total. The suggestion should mention possible overlap.";
const SYNTHESIS: &str = "\nMeal synthesis. Combine all supplied batches as observations about ONE meal. Their estimates are not additive. Match overlapping views using the food, plate, quantity and preparation, deduplicate repeated servings, and estimate the whole distinct meal from the combined evidence. One unclear view must not erase identifiable foods from another. Preserve portion cues and explain key assumptions. Give a single useful suggestion in the requested language.";
const REVIEW: &str = "\nSecond look. The first pass returned null. Reassess the actual evidence independently. Can you identify even a broad food category and use a typical portion or plausible portion interval? If so, give an approximate range and state the assumption. If genuinely unidentifiable, keep null. Never choose a generic fallback number.";

fn width(n: usize, limit: usize) -> usize {
    n.div_ceil(n.div_ceil(limit))
}

fn capacity(window: u64, per_item: u64, maximum: usize) -> usize {
    if window == 0 {
        return maximum;
    }
    (window.saturating_sub(2400) / per_item).clamp(1, maximum as u64) as usize
}

struct Analysis<F, P> {
    model: TextModel,
    data: Value,
    authorize: F,
    progress: P,
    count: usize,
}

impl ModelSession {
    /// Load only the photos needed for the current model request. The caller
    /// rechecks the journal grant on reads and on every provider call.
    pub async fn analyze_meal<F, Fut, Load, Photo, P>(
        &self,
        input: MealAnalysisInput<'_>,
        expected: Option<(&str, i64)>,
        authorize: F,
        load: Load,
        progress: P,
    ) -> Result<MealAnalysis>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<()>>,
        Load: Fn(usize, bool) -> Photo,
        Photo: Future<Output = Result<Vec<u8>>>,
        P: Fn(&'static str, usize, usize),
    {
        let selection = self.wellness_selection().await?.ok_or(Error::NoAssistant)?;
        if let Some((binding, prefs)) = expected {
            self.verify_wellness_choice(&selection, binding, prefs)?;
        }
        let mut model = TextModel::selected(self, selection);
        model.binding = Binding::DefaultAssistant;
        let count = if model.image { input.photo_count } else { 0 };
        let data = meal_message(&input, model.image)?;
        let job = Analysis {
            model,
            data,
            authorize,
            progress,
            count,
        };
        if count == 0 {
            return job.ask("", &job.data, &[], 0).await?.ok_or(Error::Remote);
        }
        job.read_album(load).await
    }
}

impl<F, Fut, P> Analysis<F, P>
where
    F: Fn() -> Fut,
    Fut: Future<Output = Result<()>>,
    P: Fn(&'static str, usize, usize),
{
    async fn ask(
        &self,
        stage: &str,
        data: &Value,
        photos: &[Picture],
        processed: usize,
    ) -> Result<Option<MealAnalysis>> {
        let mut message = Message::new("user", data.to_string());
        message.pictures = photos.to_vec();
        let mut prompt = [
            Message::new("system", format!("{INSTRUCTIONS}{stage}")),
            message,
        ];
        let has_estimates = data["batches"]
            .as_array()
            .is_some_and(|b| b.iter().any(|v| v["calorie_range"].is_object()));
        for second in [false, true] {
            let phase = if second {
                prompt[0].content.push_str(REVIEW);
                "reviewing"
            } else if photos.is_empty() && self.count > 0 {
                "synthesizing"
            } else {
                "estimating"
            };
            (self.progress)(phase, processed, self.count);
            let answer = tokio::time::timeout(
                TIMEOUT,
                self.model.request_if_fits(&prompt, &self.authorize),
            )
            .await
            .map_err(|_| Error::Remote)??;
            let Some(answer) = answer else {
                return Ok(None);
            };
            let result = comment(&answer.message.content, answer.model, self.count > 0)?;
            if let Some(preference) = self.data["private_preference"].as_str() {
                reject_preference_echo(&result, preference)?;
            }
            if second || result.calorie_range.is_some() || (photos.is_empty() && !has_estimates) {
                return Ok(Some(result));
            }
        }
        Err(Error::InvalidRecord)
    }

    async fn read_album<Load, Photo>(&self, load: Load) -> Result<MealAnalysis>
    where
        Load: Fn(usize, bool) -> Photo,
        Photo: Future<Output = Result<Vec<u8>>>,
    {
        let mut processed = 0;
        let mut reports = Vec::new();
        let mut limit = capacity(self.model.window, 1500, MAX_GROUP);
        while processed < self.count {
            let take = width(self.count - processed, limit);
            let mut photos = Vec::with_capacity(take);
            for index in processed..processed + take {
                (self.progress)("reading", processed, self.count);
                photos.push(encode_photo(&load(index, false).await?)?);
            }
            let mut pending = VecDeque::from([photos]);
            while let Some(mut group) = pending.pop_front() {
                let n = group.len();
                let partial = n < self.count;
                let stage = if partial { BATCH } else { "" };
                let mut reply = if group.iter().map(|p| p.data.len()).sum::<usize>() > WIRE_PICTURES
                {
                    None
                } else {
                    self.ask(stage, &self.data, &group, processed).await?
                };
                if reply.is_none() {
                    if n > 1 {
                        // Split by number of photos to preserve neighboring views.
                        // Test each half against both byte and upstream limits.
                        let first = n.div_ceil(2);
                        limit = limit.min(first);
                        pending.push_front(group.split_off(first));
                        pending.push_front(group);
                        continue;
                    }
                    // If one photo alone was rejected, retry a smaller inference
                    // copy once. Never modify the original in the journal.
                    let small = encode_photo(&load(processed, true).await?)?;
                    if small.data.len() < group[0].data.len() {
                        reply = self.ask(stage, &self.data, &[small], processed).await?;
                    }
                }
                let result = reply.ok_or(Error::Remote)?;
                if !partial {
                    return Ok(result);
                }
                reports.push(observation(&result));
                processed += n;
            }
        }
        self.synthesize(reports).await
    }

    /// Keep a bounded fan-in even for thousands of photos. Each successful
    /// merge reduces the number of observations. If two cannot fit, stop
    /// instead of looping or discarding evidence.
    async fn synthesize(&self, mut reports: Vec<Value>) -> Result<MealAnalysis> {
        let mut limit = capacity(self.model.window, 600, 16).max(2);
        while reports.len() > 1 {
            let mut next = Vec::new();
            let mut left = reports.as_slice();
            while left.len() > 1 {
                let n = width(left.len(), limit);
                let mut data = self.data.clone();
                data["batches"] = Value::Array(left[..n].to_vec());
                match self.ask(SYNTHESIS, &data, &[], self.count).await? {
                    Some(result) if n == reports.len() => return Ok(result),
                    Some(result) => {
                        next.push(observation(&result));
                        left = &left[n..];
                    }
                    None if n > 2 => limit = n.div_ceil(2),
                    None => return Err(Error::Remote),
                }
            }
            next.extend_from_slice(left);
            reports = next;
        }
        Err(Error::InvalidRecord)
    }
}

fn observation(result: &MealAnalysis) -> Value {
    json!({"analysis":result.analysis,"calorie_range":result.calorie_range,"suggestion":result.suggestion})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_windows_with_balanced_coverage() {
        for n in 1..=321 {
            for max in 1..=MAX_GROUP {
                let mut remaining = n;
                let mut groups = Vec::new();
                while remaining > 0 {
                    let k = width(remaining, max);
                    assert!((1..=max).contains(&k));
                    remaining -= k;
                    groups.push(k);
                }
                assert_eq!(groups.len(), n.div_ceil(max));
                assert!(groups[0] - groups.last().unwrap() <= 1);
            }
        }
        assert_eq!(width(5, 3), 3);
        assert_eq!(width(9, 8), 5);
        assert_eq!(capacity(0, 1500, 8), 8);
        assert_eq!(capacity(8192, 1500, 8), 3);
        assert_eq!(capacity(512, 1500, 8), 1);
    }
}
