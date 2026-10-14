<script setup lang="ts">
import { date, number } from "../format";
import type { Comment } from "../types";

defineProps<{ comment: Comment; reply?: boolean; translated: boolean }>();
</script>

<template>
  <article :class="'comment' + (reply ? ' reply' : '')">
    <div class="comment-meta">
      <span class="comment-author">{{ comment.author || "匿名" }}</span>
      <span>{{ date(comment.createdAt) }}</span>
      <span v-if="comment.reactions">♥ {{ number(comment.reactions, 0) }}</span>
    </div>
    <p class="comment-text">
      {{ translated && comment.translation && comment.translation !== comment.body ? comment.translation : comment.body }}
    </p>
    <p v-if="translated && comment.translation && comment.translation !== comment.body" class="comment-original">
      {{ comment.body }}
    </p>
    <CommentList
      v-for="(item, index) in comment.replies ?? []"
      :key="index"
      :comment="item"
      reply
      :translated="translated"
    />
  </article>
</template>
