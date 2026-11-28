set -eu

ensure_fifo_queue() {
  queue_name="$1"
  attributes="$2"
  if queue_url=$(aws sqs get-queue-url --queue-name "$queue_name" --query QueueUrl --output text 2>/dev/null); then
    if [ -n "$attributes" ]; then
      aws sqs set-queue-attributes --queue-url "$queue_url" --attributes "{$attributes}"
    fi
  else
    queue_url=$(aws sqs create-queue --queue-name "$queue_name" --attributes "{\"FifoQueue\":\"true\"${attributes:+,$attributes}}" --query QueueUrl --output text)
  fi
  echo "$queue_url"
}

queue_arn() {
  queue_url="$1"
  aws sqs get-queue-attributes --queue-url "$queue_url" --attribute-names QueueArn --query Attributes.QueueArn --output text
}

dead_letter_queue_url=$(ensure_fifo_queue "$WAGER_TRANSACTIONS_DEAD_LETTER_QUEUE" '"MessageRetentionPeriod":"1209600"')
dead_letter_queue_arn=$(queue_arn "$dead_letter_queue_url")

redrive_policy=$(printf '{\\"deadLetterTargetArn\\":\\"%s\\",\\"maxReceiveCount\\":\\"%s\\"}' "$dead_letter_queue_arn" "$MAXIMUM_RECEIVE_COUNT")
wager_transactions_attributes=$(printf '"VisibilityTimeout":"%s","RedrivePolicy":"%s"' "$VISIBILITY_TIMEOUT_SECONDS" "$redrive_policy")
wager_transactions_queue_url=$(ensure_fifo_queue "$WAGER_TRANSACTIONS_QUEUE" "$wager_transactions_attributes")

wagering_events_queue_url=$(ensure_fifo_queue "$WAGERING_EVENTS_QUEUE" '')

echo "ready $wager_transactions_queue_url"
echo "ready $dead_letter_queue_url"
echo "ready $wagering_events_queue_url"
